"use server";

import { z } from "zod";
import { randomUUID } from "crypto";
import { and, eq, or } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { clinics, services, users, serviceProfessionals, appointments, patients } from "@/db/schema";
import { checkBooking, VALID_TRANSITIONS, DEFAULT_DURATION_MIN } from "@/lib/availability";
import { syncAppointmentToCalendar } from "@/lib/calendar/sync";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";
import type { TenantScope } from "@/lib/guard";

const ONLINE_ACTOR = (companyId: string) => ({ id: null, name: "Agendamento online", companyId });
const onlyDigits = (s: string) => s.replace(/\D+/g, "");

// Resolve a clínica pública pelo slug (agendamento online ativo). Sem usuário.
async function loadClinicBySlug(slug: string) {
  const rows = await db
    .select({ id: clinics.id, companyId: clinics.companyId, name: clinics.name, onlineAutoConfirm: clinics.onlineAutoConfirm, publicBooking: clinics.publicBooking })
    .from(clinics)
    .where(eq(clinics.publicSlug, slug))
    .limit(1);
  const c = rows[0];
  if (!c || !c.publicBooking) return null;
  return c;
}

const bookSchema = z.object({
  slug: z.string().min(1),
  doctorId: z.string().uuid("Escolha um profissional."),
  serviceId: z.string().uuid().optional(),
  startsAt: z.string().min(1, "Escolha um horário."),
  name: z.string().trim().min(2, "Informe seu nome completo.").max(160),
  phone: z.string().trim().min(8, "Informe um telefone válido.").max(40),
  email: z.string().trim().email("E-mail inválido.").optional().or(z.literal("")),
});

export type PublicBookState = { error?: string } | undefined;

// Agendamento online do paciente (spec 8.x). Sem autenticação: valida a clínica
// pública, o profissional, o serviço e o horário pelas MESMAS regras da agenda,
// casa ou cria um único contato e cria a consulta (confirmada ou solicitada).
export async function publicBook(_prev: PublicBookState, formData: FormData): Promise<PublicBookState> {
  const parsed = bookSchema.safeParse({
    slug: formData.get("slug"),
    doctorId: formData.get("doctorId"),
    serviceId: formData.get("serviceId") || undefined,
    startsAt: formData.get("startsAt"),
    name: formData.get("name"),
    phone: formData.get("phone"),
    email: formData.get("email") || "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const data = parsed.data;

  const clinic = await loadClinicBySlug(data.slug);
  if (!clinic) return { error: "Esta página de agendamento não está disponível." };
  const companyId = clinic.companyId;
  const clinicId = clinic.id;
  const scope: TenantScope = { companyId, clinicId };

  const phone = onlyDigits(data.phone);
  if (phone.length < 8) return { error: "Informe um telefone válido." };
  const email = (data.email || "").toLowerCase();

  const start = new Date(data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Horário inválido." };

  // Profissional: médico ativo da empresa com disponibilidade (checkBooking
  // confirma a janela). Valida pertencimento à empresa.
  const doc = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, data.doctorId), eq(users.companyId, companyId), eq(users.role, "doctor"), eq(users.active, true)))
    .limit(1);
  if (!doc[0]) return { error: "Profissional indisponível." };

  // Serviço (opcional): define duração. Precisa ser ativo e da empresa; se tem
  // profissionais vinculados, o escolhido precisa estar na lista.
  let serviceId: string | null = null;
  let duration = DEFAULT_DURATION_MIN;
  if (data.serviceId) {
    const svc = await db
      .select({ id: services.id, durationMin: services.durationMin, active: services.active })
      .from(services)
      .where(and(eq(services.id, data.serviceId), eq(services.companyId, companyId)))
      .limit(1);
    if (!svc[0] || !svc[0].active) return { error: "Serviço indisponível." };
    const linked = await db.select({ doctorId: serviceProfessionals.doctorId }).from(serviceProfessionals).where(eq(serviceProfessionals.serviceId, svc[0].id));
    if (linked.length > 0 && !linked.some((l) => l.doctorId === data.doctorId)) {
      return { error: "O profissional escolhido não realiza este serviço." };
    }
    serviceId = svc[0].id;
    duration = svc[0].durationMin;
  }

  // Disponibilidade real (mesmo motor da agenda interna).
  const check = await checkBooking(scope, { doctorId: data.doctorId, startsAt: start, durationMin: duration });
  if (!check.ok) return { error: check.reason };

  // Casa um contato existente por telefone OU e-mail dentro da clínica; senão
  // cria um único novo contato (lead), sem duplicar (spec 8.2).
  const matchConds = [eq(patients.phone, phone)];
  if (email) matchConds.push(eq(patients.email, email));
  const existing = await db
    .select({ id: patients.id, name: patients.name })
    .from(patients)
    .where(and(eq(patients.companyId, companyId), eq(patients.clinicId, clinicId), or(...matchConds)!))
    .limit(1);

  let patientId: string;
  let isNew = false;
  if (existing[0]) {
    patientId = existing[0].id;
  } else {
    const [created] = await db
      .insert(patients)
      .values({ companyId, clinicId, name: data.name.trim(), phone, email: email || null, stage: "lead", source: "Agendamento online" })
      .returning({ id: patients.id });
    patientId = created.id;
    isNew = true;
  }

  const autoConfirm = clinic.onlineAutoConfirm;
  const token = randomUUID().replace(/-/g, "");
  const [appt] = await db
    .insert(appointments)
    .values({
      companyId,
      clinicId,
      patientId,
      doctorId: data.doctorId,
      serviceId,
      startsAt: start,
      endsAt: new Date(start.getTime() + duration * 60000),
      status: autoConfirm ? "confirmed" : "scheduled",
      bookedOnline: true,
      publicToken: token,
      reason: "Agendamento online",
    })
    .returning({ id: appointments.id });

  // Fase 7 §1.4: agendamento online também espelha na agenda do Google do profissional.
  await syncAppointmentToCalendar(companyId, appt.id);

  // Fase 7 §1.5: atribuição de anúncios (Meta CAPI). Contato novo vindo do site = Lead;
  // o agendamento em si = Schedule. Respeita o consentimento do contato.
  if (isNew) await enqueueCapiEvent(companyId, { eventName: "Lead", patientId, sourceType: "contact", sourceId: patientId });
  await enqueueCapiEvent(companyId, { eventName: "Schedule", patientId, sourceType: "appointment", sourceId: appt.id });

  await logAudit(ONLINE_ACTOR(companyId), {
    action: "appointment.online_book",
    targetType: "appointment",
    targetId: appt.id,
    detail: `${data.name.trim()} agendou online (${autoConfirm ? "confirmado" : "aguardando confirmação"})${isNew ? "; novo contato criado" : ""}.`,
  });
  await logContactEvent({
    companyId,
    clinicId,
    patientId,
    actor: { id: null, name: "Agendamento online" },
    kind: "lifecycle",
    detail: `Agendou online${autoConfirm ? " (confirmado)" : " (aguardando confirmação do balcão)"}.`,
  });

  revalidatePath("/agenda");
  revalidatePath("/dashboard");
  redirect(`/consulta/${token}?novo=1`);
}

// --- Autoatendimento do paciente pelo token (/consulta/<token>) -------------

async function loadApptByToken(token: string) {
  const rows = await db
    .select({ id: appointments.id, companyId: appointments.companyId, clinicId: appointments.clinicId, status: appointments.status, doctorId: appointments.doctorId, startsAt: appointments.startsAt, patientId: appointments.patientId, patientName: patients.name })
    .from(appointments)
    .innerJoin(patients, eq(appointments.patientId, patients.id))
    .where(eq(appointments.publicToken, token))
    .limit(1);
  return rows[0] ?? null;
}

export type PublicManageState = { error?: string; ok?: string } | undefined;

// Paciente confirma a própria consulta pelo link.
export async function publicConfirm(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const a = await loadApptByToken(token);
  if (!a) return;
  if (!VALID_TRANSITIONS[a.status as keyof typeof VALID_TRANSITIONS].includes("confirmed")) {
    revalidatePath(`/consulta/${token}`);
    return;
  }
  await db.update(appointments).set({ status: "confirmed" }).where(eq(appointments.id, a.id));
  await logAudit(ONLINE_ACTOR(a.companyId), { action: "appointment.online_confirm", targetType: "appointment", targetId: a.id, detail: `${a.patientName} confirmou a consulta pelo link.` });
  await logContactEvent({ companyId: a.companyId, clinicId: a.clinicId, patientId: a.patientId, actor: { id: null, name: "Agendamento online" }, kind: "lifecycle", detail: "Confirmou a consulta pelo link." });
  revalidatePath("/agenda");
  revalidatePath(`/consulta/${token}`);
}

// Paciente cancela a própria consulta pelo link.
export async function publicCancel(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  const a = await loadApptByToken(token);
  if (!a) return;
  if (!VALID_TRANSITIONS[a.status as keyof typeof VALID_TRANSITIONS].includes("canceled")) {
    revalidatePath(`/consulta/${token}`);
    return;
  }
  await db.update(appointments).set({ status: "canceled", canceledReason: "Cancelado pelo paciente (online)" }).where(eq(appointments.id, a.id));
  await logAudit(ONLINE_ACTOR(a.companyId), { action: "appointment.online_cancel", targetType: "appointment", targetId: a.id, detail: `${a.patientName} cancelou a consulta pelo link.` });
  await logContactEvent({ companyId: a.companyId, clinicId: a.clinicId, patientId: a.patientId, actor: { id: null, name: "Agendamento online" }, kind: "lifecycle", detail: "Cancelou a consulta pelo link." });
  revalidatePath("/agenda");
  revalidatePath(`/consulta/${token}`);
}

const rescheduleSchema = z.object({ token: z.string().min(1), startsAt: z.string().min(1, "Escolha um novo horário.") });

// Paciente remarca a própria consulta pelo link, respeitando a disponibilidade.
export async function publicReschedule(_prev: PublicManageState, formData: FormData): Promise<PublicManageState> {
  const parsed = rescheduleSchema.safeParse({ token: formData.get("token"), startsAt: formData.get("startsAt") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const a = await loadApptByToken(parsed.data.token);
  if (!a || !a.doctorId) return { error: "Não foi possível remarcar." };
  if (a.status === "canceled" || a.status === "done") return { error: "Esta consulta não pode ser remarcada." };

  const start = new Date(parsed.data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Horário inválido." };
  const duration = DEFAULT_DURATION_MIN;
  const scope: TenantScope = { companyId: a.companyId, clinicId: a.clinicId };
  // Mantém a duração original quando houver (endsAt - startsAt); senão, padrão.
  const check = await checkBooking(scope, { doctorId: a.doctorId, startsAt: start, durationMin: duration, excludeApptId: a.id });
  if (!check.ok) return { error: check.reason };

  await db.update(appointments).set({ startsAt: start, endsAt: new Date(start.getTime() + duration * 60000) }).where(eq(appointments.id, a.id));
  await logAudit(ONLINE_ACTOR(a.companyId), { action: "appointment.online_reschedule", targetType: "appointment", targetId: a.id, detail: `${a.patientName} remarcou a consulta pelo link.` });
  await logContactEvent({ companyId: a.companyId, clinicId: a.clinicId, patientId: a.patientId, actor: { id: null, name: "Agendamento online" }, kind: "lifecycle", detail: "Remarcou a consulta pelo link." });
  revalidatePath("/agenda");
  revalidatePath(`/consulta/${parsed.data.token}`);
  return { ok: "Consulta remarcada." };
}
