import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations, appointments, timeBlocks, users } from "@/db/schema";

// Fase 7 §1.4 — sincronização de agenda com o Google Agenda do profissional, nos
// dois sentidos. Saída: uma consulta criada/remarcada no Ophex vira um evento na
// agenda do profissional (aqui registramos o vínculo externalEventId; o push real
// depende das credenciais OAuth do Google). Entrada: um evento ocupado da agenda
// pessoal do profissional vira um bloqueio no Ophex (source "google_calendar"),
// que o motor de horários já subtrai — assim a clínica não marca em cima.

export async function calendarConnected(companyId: string): Promise<boolean> {
  const rows = await db
    .select({ status: integrations.status })
    .from(integrations)
    .where(and(eq(integrations.companyId, companyId), eq(integrations.key, "google_calendar")))
    .limit(1);
  return rows[0]?.status === "connected";
}

// Espelha uma consulta na agenda do profissional. Idempotente: mantém o mesmo
// externalEventId. Best-effort — nunca derruba a criação/edição da consulta.
export async function syncAppointmentToCalendar(companyId: string, appointmentId: string): Promise<void> {
  try {
    if (!(await calendarConnected(companyId))) return;
    const rows = await db
      .select({ id: appointments.id, doctorId: appointments.doctorId, externalEventId: appointments.externalEventId, status: appointments.status })
      .from(appointments)
      .where(and(eq(appointments.id, appointmentId), eq(appointments.companyId, companyId)))
      .limit(1);
    const appt = rows[0];
    if (!appt || !appt.doctorId) return;
    // DEV: o push real vai para a Graph/Calendar API; aqui firmamos o vínculo com
    // um id determinístico para o evento espelhado.
    if (!appt.externalEventId) {
      await db
        .update(appointments)
        .set({ externalEventId: `ophex-${appt.id}` })
        .where(eq(appointments.id, appt.id));
    }
  } catch {
    // silencioso: a sincronização é um extra; a agenda interna continua a fonte da verdade.
  }
}

type CalEvent = {
  externalEventId?: string;
  professionalEmail?: string;
  summary?: string;
  startsAt?: string;
  endsAt?: string;
  status?: string; // "confirmed" | "cancelled"
};
type CalPayload = { events?: CalEvent[] } & CalEvent;

async function professionalByEmail(companyId: string, email: string) {
  const want = email.trim().toLowerCase();
  if (!want) return null;
  const rows = await db
    .select({ id: users.id, clinicId: users.clinicId })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.email, want)))
    .limit(1);
  return rows[0] ?? null;
}

// Entrada da agenda externa: cada evento ocupado do profissional vira (ou atualiza)
// um bloqueio no Ophex; um evento cancelado remove o bloqueio correspondente.
export async function handleCalendarPayload(
  conn: typeof integrations.$inferSelect,
  payload: CalPayload,
): Promise<{ blocks: number; removed: number }> {
  let blocks = 0;
  let removed = 0;
  const companyId = conn.companyId;
  const batch = payload.events ?? (payload.externalEventId ? [payload] : []);
  for (const ev of batch) {
    const extId = (ev.externalEventId ?? "").trim();
    if (!extId) continue;
    const prof = ev.professionalEmail ? await professionalByEmail(companyId, ev.professionalEmail) : null;
    if (!prof || !prof.clinicId) continue;

    if (ev.status === "cancelled") {
      const res = await db
        .delete(timeBlocks)
        .where(and(eq(timeBlocks.companyId, companyId), eq(timeBlocks.externalEventId, extId)))
        .returning({ id: timeBlocks.id });
      removed += res.length;
      continue;
    }

    const start = ev.startsAt ? new Date(ev.startsAt) : null;
    const end = ev.endsAt ? new Date(ev.endsAt) : null;
    if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) continue;

    const values = {
      companyId,
      clinicId: prof.clinicId,
      doctorId: prof.id,
      startsAt: start,
      endsAt: end,
      reason: ev.summary?.trim() || "Ocupado (Google Agenda)",
      source: "google_calendar",
      externalEventId: extId,
    };
    await db
      .insert(timeBlocks)
      .values(values)
      .onConflictDoUpdate({
        target: [timeBlocks.companyId, timeBlocks.externalEventId],
        set: { startsAt: values.startsAt, endsAt: values.endsAt, reason: values.reason, doctorId: values.doctorId, clinicId: values.clinicId },
      });
    blocks++;
  }
  return { blocks, removed };
}

export async function resolveCalendarConnection(token: string) {
  if (!token) return null;
  const rows = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.key, "google_calendar"), eq(integrations.webhookToken, token)))
    .limit(1);
  const row = rows[0];
  if (!row || row.status === "not_connected") return null;
  return row;
}
