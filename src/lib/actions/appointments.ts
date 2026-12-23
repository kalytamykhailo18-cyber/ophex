"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { appointments, patients, users, rooms, services, serviceProfessionals, payments, paymentEvents, insurancePlans } from "@/db/schema";
import { apptStatusEnum } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { checkBooking, VALID_TRANSITIONS, DEFAULT_DURATION_MIN } from "@/lib/availability";
import { resolveWaitlistEntry } from "@/lib/waitlist";
import { createProviderCharge } from "@/lib/actions/payments";
import { syncAppointmentToCalendar } from "@/lib/calendar/sync";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { logAudit } from "@/lib/audit";
import { okResult, errResult, type FormResult } from "@/lib/form-result";

const createSchema = z.object({
  patientId: z.string().uuid("Selecione um paciente."),
  doctorId: z.string().uuid("Selecione o profissional."),
  startsAt: z.string().min(1, "Escolha um horário."),
  roomId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  prepay: z.boolean().optional(),
  reason: z.string().optional(),
  waitlistId: z.string().uuid().optional(),
  // Recorrência (spec 7 / 14.8): série semanal ou quinzenal a partir do primeiro
  // horário, por N ocorrências. "none" = agendamento único.
  repeat: z.enum(["none", "weekly", "biweekly"]).optional(),
  repeatCount: z.coerce.number().int().min(2).max(12).optional(),
});

export type ApptState = { error?: string; ok?: boolean; message?: string } | undefined;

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
    waitlistId: formData.get("waitlistId") || undefined,
    repeat: formData.get("repeat") || undefined,
    repeatCount: formData.get("repeatCount") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  const start = new Date(parsed.data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Data e hora inválidas." };

  // O paciente precisa estar no escopo do usuário; a clínica da consulta herda a do paciente.
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, payerType: patients.payerType, insurancePlanId: patients.insurancePlanId })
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

  // Monta a lista de horários da série. Sem recorrência, apenas o horário base.
  // Com recorrência, cada ocorrência seguinte é validada isoladamente contra a
  // disponibilidade; conflitos são pulados (relatados), nunca forçados.
  const input = parsed.data;
  const repeat = input.repeat ?? "none";
  const stepDays = repeat === "weekly" ? 7 : repeat === "biweekly" ? 14 : 0;
  const occurrences = repeat === "none" ? 1 : input.repeatCount ?? 2;
  const seriesId = repeat === "none" ? null : crypto.randomUUID();

  // Insere uma ocorrência e, quando houver pré-pagamento precificado, a cobrança.
  async function insertOccurrence(occStart: Date): Promise<string> {
    const [row] = await db
      .insert(appointments)
      .values({
        companyId: user.companyId,
        clinicId: patient!.clinicId,
        patientId: patient!.id,
        doctorId: input.doctorId,
        roomId,
        serviceId,
        startsAt: occStart,
        endsAt: new Date(occStart.getTime() + duration * 60 * 1000),
        status: pending ? "pending_payment" : "scheduled",
        reason: input.reason?.trim() || null,
        // Fase 7 §2.2: a consulta herda o tipo de pagador do paciente (particular x
        // convênio) e, se convênio, o plano — a frente de caixa ajusta por consulta.
        payerType: patient!.payerType,
        insurancePlanId: patient!.payerType === "insurance" ? patient!.insurancePlanId : null,
        seriesId,
        // Toda consulta ganha um token de autoatendimento (único por ocorrência),
        // para o paciente abrir /consulta/<token>: confirmar, remarcar, cancelar e
        // adicionar à agenda — não só as agendadas online.
        publicToken: crypto.randomUUID().replace(/-/g, ""),
      })
      .returning({ id: appointments.id });
    if (pending && service) {
      const amount = patient!.payerType === "insurance" && service.insurancePriceCents != null ? service.insurancePriceCents : service.priceCents;
      if (amount > 0) {
        const [charge] = await db
          .insert(payments)
          .values({
            companyId: user.companyId,
            clinicId: patient!.clinicId,
            patientId: patient!.id,
            appointmentId: row.id,
            description: service.name,
            amountCents: amount,
            method: "pix",
            status: "pending",
          })
          .returning({ id: payments.id });
        // §5.1: toda cobrança gera registro na sua linha do tempo (aqui, o
        // pré-pagamento nasce com o evento de criação, atribuído a quem agendou).
        await db.insert(paymentEvents).values({
          companyId: user.companyId,
          paymentId: charge.id,
          type: "created",
          label: "Cobrança criada (pré-pagamento)",
          detail: `${service.name} · pré-pagamento da consulta`,
          amountCents: amount,
          actorId: user.id,
          actorName: user.name,
        });
        // Fase 4 §3: gera o link real da cobrança no provedor (Asaas) para o
        // pré-pagamento, quando a conta está conectada. O webhook é que confirma.
        await createProviderCharge({
          companyId: user.companyId,
          paymentId: charge.id,
          method: "pix",
          amountCents: amount,
          dueDate: null,
          description: service.name,
        });
      }
    }
    // Fase 7 §1.4: espelha a consulta na agenda do Google do profissional (se conectada).
    await syncAppointmentToCalendar(user.companyId, row.id);
    // Fase 7 §1.5: evento de conversão Schedule para a Meta CAPI (respeita consentimento).
    await enqueueCapiEvent(user.companyId, { eventName: "Schedule", patientId: patient!.id, sourceType: "appointment", sourceId: row.id });
    return row.id;
  }

  // Base: já validada acima.
  const baseId = await insertOccurrence(start);
  let createdCount = 1;
  let skipped = 0;
  for (let i = 1; i < occurrences; i++) {
    const occStart = new Date(start.getTime() + i * stepDays * 86400000);
    const occCheck = await checkBooking(user, { doctorId: input.doctorId, startsAt: occStart, durationMin: duration, roomId });
    if (occCheck.ok) {
      await insertOccurrence(occStart);
      createdCount++;
    } else {
      skipped++;
    }
  }

  // Se este agendamento encaixou uma vaga da lista de espera, marca a entrada
  // como atendida (best-effort; não derruba a consulta já criada).
  if (parsed.data.waitlistId) {
    await resolveWaitlistEntry(user, parsed.data.waitlistId, baseId);
    revalidatePath("/agenda/espera");
  }

  revalidatePath("/agenda");
  revalidatePath("/dashboard");
  if (repeat !== "none") {
    const base = `Série criada: ${createdCount} ${createdCount === 1 ? "consulta" : "consultas"}`;
    return { ok: true, message: skipped > 0 ? `${base}. ${skipped} ${skipped === 1 ? "horário em conflito foi pulado" : "horários em conflito foram pulados"}.` : `${base}.` };
  }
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

  // Fase 7 §1.4: o novo horário se reflete na agenda do Google do profissional.
  await syncAppointmentToCalendar(user.companyId, appt.id);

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

// ---- Faturamento: particular x convênio por consulta (Fase 7 §2.2) -------
export async function setAppointmentInsurance(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return errResult("Consulta inválida.");
  const appt = await loadAppt(user, id);
  if (!appt) return errResult("Consulta fora do seu acesso.");
  const payerType = String(formData.get("payerType") ?? "private") === "insurance" ? "insurance" : "private";

  if (payerType === "private") {
    await db
      .update(appointments)
      .set({ payerType: "private", insurancePlanId: null, authorizationCode: null })
      .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  } else {
    const planId = String(formData.get("insurancePlanId") ?? "") || null;
    let validPlan: string | null = null;
    if (planId) {
      const r = await db
        .select({ id: insurancePlans.id })
        .from(insurancePlans)
        .where(and(eq(insurancePlans.id, planId), eq(insurancePlans.companyId, user.companyId)))
        .limit(1);
      if (r[0]) validPlan = r[0].id;
    }
    await db
      .update(appointments)
      .set({ payerType: "insurance", insurancePlanId: validPlan, authorizationCode: String(formData.get("authorizationCode") ?? "").trim() || null })
      .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "appointment.insurance", targetType: "appointment", targetId: id, detail: `Marcou a consulta como ${payerType === "insurance" ? "convênio" : "particular"}.` },
  );
  revalidateAppt();
  return okResult(`Faturamento salvo: ${payerType === "insurance" ? "convênio" : "particular"}.`);
}

// ---- Administrative note ------------------------------------------------
export async function setAppointmentNote(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return errResult("Consulta inválida.");
  const appt = await loadAppt(user, id);
  if (!appt) return errResult("Consulta fora do seu acesso.");
  const note = String(formData.get("note") ?? "").trim();
  await db
    .update(appointments)
    .set({ adminNote: note || null })
    .where(and(eq(appointments.id, id), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  revalidateAppt();
  return okResult(note ? "Nota salva." : "Nota removida.");
}
