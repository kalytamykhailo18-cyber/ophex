import "server-only";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { clinics, services, users, serviceProfessionals, availabilityRules, appointments, patients, payments } from "@/db/schema";
import { freeSlots, DEFAULT_DURATION_MIN, type Slot } from "@/lib/availability";
import { AR_OPEN_STATUSES } from "@/lib/books";
import { tenantSuspended } from "@/lib/entitlements";
import type { TenantScope } from "@/lib/guard";

export type PublicClinic = {
  id: string;
  companyId: string;
  name: string;
  brandColor: string | null;
  logoUrl: string | null;
  addressText: string | null;
  phone: string | null;
  timezone: string;
  onlineAutoConfirm: boolean;
};

// Resolve a clínica de uma página pública pelo slug. Só retorna quando o
// agendamento online está ativo (publicBooking). Qualquer outro caso = null.
export async function loadPublicClinic(slug: string): Promise<PublicClinic | null> {
  if (!slug) return null;
  const rows = await db
    .select({
      id: clinics.id,
      companyId: clinics.companyId,
      name: clinics.name,
      brandColor: clinics.brandColor,
      logoUrl: clinics.logoUrl,
      addressText: clinics.addressText,
      phone: clinics.phone,
      timezone: clinics.timezone,
      onlineAutoConfirm: clinics.onlineAutoConfirm,
      publicBooking: clinics.publicBooking,
    })
    .from(clinics)
    .where(eq(clinics.publicSlug, slug))
    .limit(1);
  const c = rows[0];
  if (!c || !c.publicBooking) return null;
  // Inquilino suspenso não aceita novos agendamentos online (mesma regra do app).
  if (await tenantSuspended(c.companyId)) return null;
  return {
    id: c.id,
    companyId: c.companyId,
    name: c.name,
    brandColor: c.brandColor,
    logoUrl: c.logoUrl,
    addressText: c.addressText,
    phone: c.phone,
    timezone: c.timezone,
    onlineAutoConfirm: c.onlineAutoConfirm,
  };
}

export type PublicService = { id: string; name: string; durationMin: number; priceCents: number };

export async function publicServices(companyId: string): Promise<PublicService[]> {
  return db
    .select({ id: services.id, name: services.name, durationMin: services.durationMin, priceCents: services.priceCents })
    .from(services)
    .where(and(eq(services.companyId, companyId), eq(services.active, true)))
    .orderBy(asc(services.name));
}

export type PublicProfessional = { id: string; name: string };

// Profissionais oferecidos publicamente: médicos ativos da empresa que têm
// disponibilidade configurada nesta clínica. Se um serviço foi escolhido e ele
// tem profissionais vinculados, restringe a esses.
export async function publicProfessionals(companyId: string, clinicId: string, serviceId?: string): Promise<PublicProfessional[]> {
  // Médicos com regra de disponibilidade nesta clínica.
  const withRules = await db
    .selectDistinct({ doctorId: availabilityRules.doctorId })
    .from(availabilityRules)
    .where(and(eq(availabilityRules.companyId, companyId), eq(availabilityRules.clinicId, clinicId)));
  let allowed = withRules.map((r) => r.doctorId);
  if (allowed.length === 0) return [];

  if (serviceId) {
    const linked = await db
      .select({ doctorId: serviceProfessionals.doctorId })
      .from(serviceProfessionals)
      .where(eq(serviceProfessionals.serviceId, serviceId));
    if (linked.length > 0) {
      const set = new Set(linked.map((l) => l.doctorId));
      allowed = allowed.filter((id) => set.has(id));
    }
  }
  if (allowed.length === 0) return [];

  return db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.role, "doctor"), eq(users.active, true), inArray(users.id, allowed)))
    .orderBy(asc(users.name));
}

// Duração efetiva de um horário oferecido publicamente: a do serviço ativo
// escolhido, ou o padrão quando "A combinar". MESMA regra do publicBook, para a
// grade oferecida casar com o que o envio aceita. Sem isto, a página montava os
// horários pela grade do profissional (slotMinutes) ignorando a duração real do
// serviço: um serviço de 60min numa grade de 30min oferecia horários no fim da
// janela (ou colados no próximo atendimento, com o buffer) que o checkBooking
// recusava no envio — o paciente escolhia um horário "livre" e levava erro.
// Serviço inexistente/inativo/de outra empresa cai no padrão (não confia no id).
export async function publicBookingDuration(companyId: string, serviceId: string | null): Promise<number> {
  if (!serviceId) return DEFAULT_DURATION_MIN;
  const [svc] = await db
    .select({ durationMin: services.durationMin })
    .from(services)
    .where(and(eq(services.id, serviceId), eq(services.companyId, companyId), eq(services.active, true)))
    .limit(1);
  return svc?.durationMin ?? DEFAULT_DURATION_MIN;
}

// Horários livres de um profissional num dia, usando o mesmo motor da agenda
// interna, apenas com escopo sem usuário autenticado.
export async function publicFreeSlots(companyId: string, clinicId: string, doctorId: string, date: Date, durationMin?: number): Promise<Slot[]> {
  const scope: TenantScope = { companyId, clinicId };
  return freeSlots(scope, { doctorId, date, durationMin });
}

export type TokenAppointment = {
  id: string;
  companyId: string;
  clinicId: string;
  status: string;
  startsAt: Date;
  endsAt: Date | null;
  doctorId: string | null;
  doctorName: string | null;
  serviceId: string | null;
  serviceName: string | null;
  patientId: string;
  patientName: string;
  clinicName: string;
  brandColor: string | null;
  logoUrl: string | null;
  timezone: string;
  // Pré-pagamento pendente (consulta retida): valor e link da cobrança, para o
  // paciente pagar pela própria página. Ausente quando não há cobrança pendente.
  payAmountCents: number | null;
  payInvoiceUrl: string | null;
};

// Carrega a consulta pela chave pública do paciente (/consulta/<token>).
export async function loadByToken(token: string): Promise<TokenAppointment | null> {
  if (!token) return null;
  const rows = await db
    .select({
      id: appointments.id,
      companyId: appointments.companyId,
      clinicId: appointments.clinicId,
      status: appointments.status,
      startsAt: appointments.startsAt,
      endsAt: appointments.endsAt,
      doctorId: appointments.doctorId,
      doctorName: users.name,
      serviceId: appointments.serviceId,
      serviceName: services.name,
      patientId: appointments.patientId,
      patientName: patients.name,
      clinicName: clinics.name,
      brandColor: clinics.brandColor,
      logoUrl: clinics.logoUrl,
      timezone: clinics.timezone,
    })
    .from(appointments)
    .innerJoin(patients, eq(appointments.patientId, patients.id))
    .innerJoin(clinics, eq(appointments.clinicId, clinics.id))
    .leftJoin(users, eq(appointments.doctorId, users.id))
    .leftJoin(services, eq(appointments.serviceId, services.id))
    .where(eq(appointments.publicToken, token))
    .limit(1);
  const appt = rows[0];
  if (!appt) return null;
  // Cobrança em aberto vinculada (só relevante enquanto a consulta aguarda o
  // pré-pagamento). A mais recente, caso haja mais de uma. Usa o conjunto aberto
  // canônico, não só "pending": o link do provedor (asaasInvoiceUrl) só existe
  // depois que a cobrança é enviada (pending→sent), então filtrar por "pending"
  // escondia justamente o valor e o link de pagamento assim que ficavam úteis.
  let payAmountCents: number | null = null;
  let payInvoiceUrl: string | null = null;
  if (appt.status === "pending_payment") {
    const [pay] = await db
      .select({ amountCents: payments.amountCents, invoiceUrl: payments.asaasInvoiceUrl })
      .from(payments)
      .where(and(eq(payments.appointmentId, appt.id), inArray(payments.status, [...AR_OPEN_STATUSES])))
      .orderBy(desc(payments.createdAt))
      .limit(1);
    if (pay) {
      payAmountCents = pay.amountCents;
      payInvoiceUrl = pay.invoiceUrl ?? null;
    }
  }
  return { ...appt, payAmountCents, payInvoiceUrl };
}
