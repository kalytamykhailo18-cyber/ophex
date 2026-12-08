"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { appointments, patients, users, rooms, services, serviceProfessionals, payments } from "@/db/schema";
import { apptStatusEnum } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { checkBooking, VALID_TRANSITIONS, DEFAULT_DURATION_MIN } from "@/lib/availability";
import { logAudit } from "@/lib/audit";

const createSchema = z.object({
  patientId: z.string().uuid("Selecione um paciente."),
  doctorId: z.string().uuid("Selecione o profissional."),
  startsAt: z.string().min(1, "Escolha um horário."),
  roomId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  prepay: z.boolean().optional(),
  reason: z.string().optional(),
});

export type ApptState = { error?: string; ok?: boolean } | undefined;

export async function createAppointment(
  _prev: ApptState,
  formData: FormData,
): Promise<ApptState> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const parsed = createSchema.safeParse({
    patientId: formData.get("patientId"),
    doctorId: formData.get("doctorId"),
    startsAt: formData.get("startsAt"),
    roomId: formData.get("roomId") || undefined,
    serviceId: formData.get("serviceId") || undefined,
    prepay: formData.get("prepay") === "on",
    reason: formData.get("reason") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  const start = new Date(parsed.data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Data e hora inválidas." };

  // O paciente precisa estar no escopo do usuário; a clínica da consulta herda a do paciente.
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, payerType: patients.payerType })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = rows[0];
  if (!patient) return { error: "Paciente fora do seu acesso." };

  // O profissional precisa ser um médico da empresa, no escopo do usuário.
  const docRows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, parsed.data.doctorId), eq(users.companyId, user.companyId), eq(users.role, "doctor")))
    .limit(1);
  if (!docRows[0]) return { error: "Profissional inválido." };

  // A sala (se escolhida) precisa pertencer à clínica do paciente e estar ativa.
  let roomId: string | null = null;
  if (parsed.data.roomId) {
    const roomRows = await db
      .select({ id: rooms.id })
      .from(rooms)
      .where(and(eq(rooms.id, parsed.data.roomId), eq(rooms.clinicId, patient.clinicId), eq(rooms.active, true), tenantFilter(user, rooms.companyId, rooms.clinicId)))
      .limit(1);
    if (!roomRows[0]) return { error: "Sala inválida para esta clínica." };
    roomId = roomRows[0].id;
  }

  // O serviço (se escolhido) define a duração, o preço e a regra de pré-pagamento
  // (spec 14.6). Serviço inativo não aceita novos agendamentos.
  let serviceId: string | null = null;
  let duration = DEFAULT_DURATION_MIN;
  let service: { id: string; name: string; durationMin: number; priceCents: number; insurancePriceCents: number | null; prepayRule: "none" | "optional" | "required" } | null = null;
  if (parsed.data.serviceId) {
    const svcRows = await db
      .select({ id: services.id, name: services.name, durationMin: services.durationMin, priceCents: services.priceCents, insurancePriceCents: services.insurancePriceCents, prepayRule: services.prepayRule, active: services.active })
      .from(services)
      .where(and(eq(services.id, parsed.data.serviceId), eq(services.companyId, user.companyId)))
      .limit(1);
    const svc = svcRows[0];
    if (!svc) return { error: "Serviço inválido." };
    if (!svc.active) return { error: "Este serviço está inativo e não aceita novos agendamentos." };

    // Se o serviço tem profissionais vinculados, o escolhido precisa estar na lista.
    const linked = await db
      .select({ doctorId: serviceProfessionals.doctorId })
      .from(serviceProfessionals)
      .where(eq(serviceProfessionals.serviceId, svc.id));
    if (linked.length > 0 && !linked.some((l) => l.doctorId === parsed.data.doctorId)) {
      return { error: "O profissional escolhido não realiza este serviço." };
    }
    serviceId = svc.id;
    duration = svc.durationMin;
    service = { id: svc.id, name: svc.name, durationMin: svc.durationMin, priceCents: svc.priceCents, insurancePriceCents: svc.insurancePriceCents, prepayRule: svc.prepayRule };
  }

  // Validação de disponibilidade e conflitos, já com a duração do serviço
  // (spec 7.0 / 14.8: nunca um encaixe impossível).
  const check = await checkBooking(user, { doctorId: parsed.data.doctorId, startsAt: start, durationMin: duration, roomId });
  if (!check.ok) return { error: check.reason };

  // Regra de pré-pagamento: "exigido" sempre entra pendente; "opcional" entra
  // pendente se o operador marcou cobrar; sem serviço, a flag manual decide.
  const prepayRequired = service?.prepayRule === "required";
  const prepayOptional = service?.prepayRule === "optional" && parsed.data.prepay === true;
  const prepayManual = !service && parsed.data.prepay === true;
  const pending = prepayRequired || prepayOptional || prepayManual;

  const [created] = await db
    .insert(appointments)
    .values({
      companyId: user.companyId,
      clinicId: patient.clinicId,
      patientId: patient.id,
      doctorId: parsed.data.doctorId,
      roomId,
      serviceId,
      startsAt: start,
      endsAt: new Date(start.getTime() + duration * 60 * 1000),
      status: pending ? "pending_payment" : "scheduled",
      reason: parsed.data.reason?.trim() || null,
    })
    .returning({ id: appointments.id });

  // Cobrança vinculada quando há pré-pagamento com serviço precificado. O preço
  // segue o tipo de pagador do paciente (convênio x particular). O envio do link
  // real (Asaas) entra na Fase 4; aqui a cobrança nasce pendente.
  if (pending && service) {
    const amount = patient.payerType === "insurance" && service.insurancePriceCents != null ? service.insurancePriceCents : service.priceCents;
    if (amount > 0) {
      await db.insert(payments).values({
        companyId: user.companyId,
        clinicId: patient.clinicId,
        patientId: patient.id,
        appointmentId: created.id,
        description: service.name,
        amountCents: amount,
        method: "pix",
        status: "pending",
      });
    }
  }

  revalidatePath("/agenda");
  revalidatePath("/dashboard");
  return { ok: true };
}

const statusSchema = z.enum(apptStatusEnum.enumValues);
const MANAGEMENT = new Set(["owner", "admin", "manager"]);

// Lê uma consulta no escopo do usuário (ou null). Base de todas as ações 7.2.
async function loadAppt(user: Awaited<ReturnType<typeof requireUser>>, id: string) {
  const rows = await db
    .select({ id: appointments.id, status: appointments.status, doctorId: appointments.doctorId, patientId: appointments.patientId, startsAt: appointments.startsAt, endsAt: appointments.endsAt, roomId: appointments.roomId })
    .from(appointments)
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

function revalidateAppt() {
  revalidatePath("/agenda");
  revalidatePath("/dashboard");
}

export async function setAppointmentStatus(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  const status = statusSchema.safeParse(formData.get("status"));
  if (!id || !status.success) return;

  // Lê o estado atual (no escopo) para validar a transição.
  const cur = await db
    .select({ status: appointments.status })
    .from(appointments)
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .limit(1);
  const current = cur[0]?.status;
  if (!current) return;

  // Só transições válidas a partir do estado atual.
  if (!VALID_TRANSITIONS[current].includes(status.data)) return;

  // Confirmar um "pendente de pagamento" à mão é um override de gestão; a
  // secretária não força a confirmação antes do pagamento (spec 7.1).
  if (current === "pending_payment" && status.data === "confirmed" && !MANAGEMENT.has(user.role)) {
    return;
  }

  await db
    .update(appointments)
    .set({ status: status.data })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));

  revalidateAppt();
}

// ---- Cancel with a captured reason (spec 7.2) ---------------------------
export async function cancelAppointment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id) return;
  const appt = await loadAppt(user, id);
  if (!appt) return;
  if (!VALID_TRANSITIONS[appt.status].includes("canceled")) return;

  await db
    .update(appointments)
    .set({ status: "canceled", canceledReason: reason || null })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "appointment.cancel", targetType: "appointment", detail: reason ? `Cancelou uma consulta: ${reason}` : "Cancelou uma consulta." },
  );
  revalidateAppt();
}

// ---- Reschedule (validated against availability/conflicts) --------------
const rescheduleSchema = z.object({
  id: z.string().uuid(),
  startsAt: z.string().min(1, "Escolha um horário."),
  roomId: z.string().uuid().optional(),
});

export async function rescheduleAppointment(_prev: ApptState, formData: FormData): Promise<ApptState> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const parsed = rescheduleSchema.safeParse({
    id: formData.get("id"),
    startsAt: formData.get("startsAt"),
    roomId: formData.get("roomId") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const appt = await loadAppt(user, parsed.data.id);
  if (!appt) return { error: "Consulta fora do seu acesso." };
  if (appt.status === "done" || appt.status === "canceled") return { error: "Esta consulta não pode ser reagendada." };
  if (!appt.doctorId) return { error: "A consulta não tem profissional para validar o horário." };

  const start = new Date(parsed.data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Data e hora inválidas." };

  let roomId: string | null = appt.roomId;
  if (parsed.data.roomId !== undefined) roomId = parsed.data.roomId || null;

  const check = await checkBooking(user, { doctorId: appt.doctorId, startsAt: start, roomId, excludeApptId: appt.id });
  if (!check.ok) return { error: check.reason };

  await db
    .update(appointments)
    .set({ startsAt: start, endsAt: new Date(start.getTime() + DEFAULT_DURATION_MIN * 60 * 1000), roomId })
    .where(and(eq(appointments.id, appt.id), tenantFilter(user, appointments.companyId, appointments.clinicId)));

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "appointment.reschedule", targetType: "appointment", detail: `Reagendou uma consulta para ${start.toLocaleString("pt-BR")}.` },
  );
  revalidateAppt();
  return { ok: true };
}

// ---- Check-in / arrival -------------------------------------------------
export async function setCheckIn(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const appt = await loadAppt(user, id);
  if (!appt) return;
  if (appt.status === "canceled" || appt.status === "no_show") return;
  await db
    .update(appointments)
    .set({ checkInAt: new Date() })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  revalidateAppt();
}

// ---- Administrative note ------------------------------------------------
export async function setAppointmentNote(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const appt = await loadAppt(user, id);
  if (!appt) return;
  const note = String(formData.get("note") ?? "").trim();
  await db
    .update(appointments)
    .set({ adminNote: note || null })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  revalidateAppt();
}
