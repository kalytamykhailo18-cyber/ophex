import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { clinics, services, users, serviceProfessionals, availabilityRules, appointments, patients } from "@/db/schema";
import { freeSlots, type Slot } from "@/lib/availability";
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

// Horários livres de um profissional num dia, usando o mesmo motor da agenda
// interna, apenas com escopo sem usuário autenticado.
export async function publicFreeSlots(companyId: string, clinicId: string, doctorId: string, date: Date): Promise<Slot[]> {
  const scope: TenantScope = { companyId, clinicId };
  return freeSlots(scope, { doctorId, date });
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
  return rows[0] ?? null;
}
