"use server";

import { z } from "zod";
import { and, eq, gte } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { availabilityRules, timeBlocks, users, clinics, rooms, clinicHolidays, appointments } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

export type AvailState = { error?: string; ok?: boolean } | undefined;

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const SLOT_CHOICES = [15, 20, 30, 45, 60];

function hmToMinutes(s: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

async function requireManagement(): Promise<Awaited<ReturnType<typeof requireUser>> | null> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  if (!MANAGEMENT.has(user.role)) return null;
  return user;
}

// O profissional precisa ser um médico da empresa, com clínica (a agenda é por
// clínica). Devolve a clínica para escopar a regra/bloqueio.
async function resolveDoctor(
  user: Awaited<ReturnType<typeof requireUser>>,
  doctorId: string,
): Promise<{ ok: true; clinicId: string; name: string } | { ok: false; error: string }> {
  const rows = await db
    .select({ id: users.id, name: users.name, clinicId: users.clinicId })
    .from(users)
    .where(and(eq(users.id, doctorId), eq(users.companyId, user.companyId), eq(users.role, "doctor")))
    .limit(1);
  const d = rows[0];
  if (!d) return { ok: false, error: "Profissional inválido." };
  if (!d.clinicId) return { ok: false, error: "O profissional não está vinculado a uma clínica." };
  return { ok: true, clinicId: d.clinicId, name: d.name };
}

// A clínica precisa estar no escopo do usuário.
async function resolveClinic(
  user: Awaited<ReturnType<typeof requireUser>>,
  clinicId: string,
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const rows = await db
    .select({ name: clinics.name })
    .from(clinics)
    .where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId), tenantFilter(user, clinics.companyId, clinics.id)))
    .limit(1);
  if (!rows[0]) return { ok: false, error: "Clínica fora do seu acesso." };
  return { ok: true, name: rows[0].name };
}

// Consultas futuras (não canceladas) de um médico que caem dentro de uma janela
// semanal — usado para nunca remover uma regra sem mostrar o que ela sustenta.
async function futureApptsInWindow(
  user: Awaited<ReturnType<typeof requireUser>>,
  doctorId: string,
  weekday: number,
  startMinute: number,
  endMinute: number,
): Promise<number> {
  const rows = await db
    .select({ startsAt: appointments.startsAt, status: appointments.status })
    .from(appointments)
    .where(
      and(
        eq(appointments.doctorId, doctorId),
        gte(appointments.startsAt, new Date()),
        tenantFilter(user, appointments.companyId, appointments.clinicId),
      ),
    );
  return rows.filter((a) => {
    if (a.status === "canceled") return false;
    const d = a.startsAt;
    if (d.getDay() !== weekday) return false;
    const mm = d.getHours() * 60 + d.getMinutes();
    return mm >= startMinute && mm < endMinute;
  }).length;
}

// ---- Weekly working hours ------------------------------------------------

const ruleSchema = z.object({
  doctorId: z.string().uuid(),
  weekday: z.coerce.number().int().min(0).max(6),
  start: z.string(),
  end: z.string(),
  slotMinutes: z.coerce.number().int(),
});

export async function addAvailabilityRule(_prev: AvailState, formData: FormData): Promise<AvailState> {
  const user = await requireManagement();
  if (!user) return { error: "Apenas gestão configura a disponibilidade." };

  const parsed = ruleSchema.safeParse({
    doctorId: formData.get("doctorId"),
    weekday: formData.get("weekday"),
    start: formData.get("start"),
    end: formData.get("end"),
    slotMinutes: formData.get("slotMinutes"),
  });
  if (!parsed.success) return { error: "Dados inválidos." };
  if (!SLOT_CHOICES.includes(parsed.data.slotMinutes)) return { error: "Duração de encaixe inválida." };

  const startMin = hmToMinutes(parsed.data.start);
  const endMin = hmToMinutes(parsed.data.end);
  if (startMin == null || endMin == null) return { error: "Horário inválido." };
  if (endMin <= startMin) return { error: "O fim deve ser depois do início." };
  if (startMin + parsed.data.slotMinutes > endMin) return { error: "A janela é menor que um encaixe; não sobra horário." };

  const doc = await resolveDoctor(user, parsed.data.doctorId);
  if (!doc.ok) return { error: doc.error };

  await db.insert(availabilityRules).values({
    companyId: user.companyId,
    clinicId: doc.clinicId,
    doctorId: parsed.data.doctorId,
    weekday: parsed.data.weekday,
    startMinute: startMin,
    endMinute: endMin,
    slotMinutes: parsed.data.slotMinutes,
  });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "availability.rule_add", targetType: "professional", targetLabel: doc.name, detail: `Adicionou janela de atendimento para ${doc.name}.` },
  );
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
  return { ok: true };
}

// Removal is conflict-aware: a rule that still holds future appointments is not
// dropped silently (spec 14.8) — the caller must confirm with force=1.
export async function deleteAvailabilityRule(formData: FormData): Promise<void> {
  const user = await requireManagement();
  if (!user) return;
  const id = String(formData.get("id") ?? "");
  if (!id) return;

  const rows = await db
    .select({ doctorId: availabilityRules.doctorId, weekday: availabilityRules.weekday, startMinute: availabilityRules.startMinute, endMinute: availabilityRules.endMinute })
    .from(availabilityRules)
    .where(and(eq(availabilityRules.id, id), tenantFilter(user, availabilityRules.companyId, availabilityRules.clinicId)))
    .limit(1);
  const rule = rows[0];
  if (!rule) return;

  const force = String(formData.get("force") ?? "") === "1";
  if (!force) {
    const conflicts = await futureApptsInWindow(user, rule.doctorId, rule.weekday, rule.startMinute, rule.endMinute);
    if (conflicts > 0) return; // defensivo: a UI exige confirmação explícita
  }

  await db
    .delete(availabilityRules)
    .where(and(eq(availabilityRules.id, id), tenantFilter(user, availabilityRules.companyId, availabilityRules.clinicId)));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "availability.rule_remove", targetType: "professional", detail: force ? "Removeu uma janela de atendimento com consultas futuras." : "Removeu uma janela de atendimento." },
  );
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
}

// ---- One-off blocks / time off ------------------------------------------

const blockSchema = z.object({
  doctorId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida."),
  start: z.string(),
  end: z.string(),
  reason: z.string().optional(),
});

export async function addTimeBlock(_prev: AvailState, formData: FormData): Promise<AvailState> {
  const user = await requireManagement();
  if (!user) return { error: "Apenas gestão configura a disponibilidade." };

  const parsed = blockSchema.safeParse({
    doctorId: formData.get("doctorId"),
    date: formData.get("date"),
    start: formData.get("start"),
    end: formData.get("end"),
    reason: formData.get("reason") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const startMin = hmToMinutes(parsed.data.start);
  const endMin = hmToMinutes(parsed.data.end);
  if (startMin == null || endMin == null) return { error: "Horário inválido." };
  if (endMin <= startMin) return { error: "O fim deve ser depois do início." };

  const doc = await resolveDoctor(user, parsed.data.doctorId);
  if (!doc.ok) return { error: doc.error };

  const [y, m, d] = parsed.data.date.split("-").map(Number);
  const startsAt = new Date(y, m - 1, d, Math.floor(startMin / 60), startMin % 60, 0, 0);
  const endsAt = new Date(y, m - 1, d, Math.floor(endMin / 60), endMin % 60, 0, 0);

  await db.insert(timeBlocks).values({
    companyId: user.companyId,
    clinicId: doc.clinicId,
    doctorId: parsed.data.doctorId,
    startsAt,
    endsAt,
    reason: parsed.data.reason?.trim() || null,
  });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "availability.block_add", targetType: "professional", targetLabel: doc.name, detail: `Bloqueou horário de ${doc.name} em ${parsed.data.date}.` },
  );
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
  return { ok: true };
}

export async function deleteTimeBlock(formData: FormData): Promise<void> {
  const user = await requireManagement();
  if (!user) return;
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await db
    .delete(timeBlocks)
    .where(and(eq(timeBlocks.id, id), tenantFilter(user, timeBlocks.companyId, timeBlocks.clinicId)));
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
}

// ---- Clinic booking rules (window + buffer) ------------------------------

const clinicRulesSchema = z.object({
  clinicId: z.string().uuid(),
  horizonDays: z.coerce.number().int().min(1).max(365),
  minNoticeMinutes: z.coerce.number().int().min(0).max(43200),
  bufferMinutes: z.coerce.number().int().min(0).max(240),
});

export async function setClinicRules(_prev: AvailState, formData: FormData): Promise<AvailState> {
  const user = await requireManagement();
  if (!user) return { error: "Apenas gestão configura a disponibilidade." };

  const parsed = clinicRulesSchema.safeParse({
    clinicId: formData.get("clinicId"),
    horizonDays: formData.get("horizonDays"),
    minNoticeMinutes: formData.get("minNoticeMinutes"),
    bufferMinutes: formData.get("bufferMinutes"),
  });
  if (!parsed.success) return { error: "Valores inválidos." };

  const clinic = await resolveClinic(user, parsed.data.clinicId);
  if (!clinic.ok) return { error: clinic.error };

  await db
    .update(clinics)
    .set({
      bookingHorizonDays: parsed.data.horizonDays,
      minNoticeMinutes: parsed.data.minNoticeMinutes,
      bufferMinutes: parsed.data.bufferMinutes,
    })
    .where(and(eq(clinics.id, parsed.data.clinicId), eq(clinics.companyId, user.companyId)));

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "availability.clinic_rules", targetType: "clinic", targetLabel: clinic.name, detail: `Ajustou as regras de agendamento de ${clinic.name}.` },
  );
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
  return { ok: true };
}

// ---- Holidays ------------------------------------------------------------

const holidaySchema = z.object({
  clinicId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Data inválida."),
  name: z.string().trim().min(1, "Dê um nome ao feriado."),
});

export async function addHoliday(_prev: AvailState, formData: FormData): Promise<AvailState> {
  const user = await requireManagement();
  if (!user) return { error: "Apenas gestão configura a disponibilidade." };

  const parsed = holidaySchema.safeParse({
    clinicId: formData.get("clinicId"),
    date: formData.get("date"),
    name: formData.get("name"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const clinic = await resolveClinic(user, parsed.data.clinicId);
  if (!clinic.ok) return { error: clinic.error };

  await db
    .insert(clinicHolidays)
    .values({ companyId: user.companyId, clinicId: parsed.data.clinicId, date: parsed.data.date, name: parsed.data.name })
    .onConflictDoNothing({ target: [clinicHolidays.clinicId, clinicHolidays.date] });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "availability.holiday_add", targetType: "clinic", targetLabel: clinic.name, detail: `Adicionou o feriado ${parsed.data.name} em ${parsed.data.date}.` },
  );
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
  return { ok: true };
}

export async function deleteHoliday(formData: FormData): Promise<void> {
  const user = await requireManagement();
  if (!user) return;
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await db
    .delete(clinicHolidays)
    .where(and(eq(clinicHolidays.id, id), tenantFilter(user, clinicHolidays.companyId, clinicHolidays.clinicId)));
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
}

// ---- Rooms ---------------------------------------------------------------

const roomSchema = z.object({
  clinicId: z.string().uuid(),
  name: z.string().trim().min(1, "Dê um nome à sala."),
});

export async function addRoom(_prev: AvailState, formData: FormData): Promise<AvailState> {
  const user = await requireManagement();
  if (!user) return { error: "Apenas gestão configura a disponibilidade." };

  const parsed = roomSchema.safeParse({ clinicId: formData.get("clinicId"), name: formData.get("name") });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const clinic = await resolveClinic(user, parsed.data.clinicId);
  if (!clinic.ok) return { error: clinic.error };

  await db.insert(rooms).values({ companyId: user.companyId, clinicId: parsed.data.clinicId, name: parsed.data.name });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "availability.room_add", targetType: "clinic", targetLabel: clinic.name, detail: `Adicionou a sala ${parsed.data.name}.` },
  );
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
  return { ok: true };
}

export async function deleteRoom(formData: FormData): Promise<void> {
  const user = await requireManagement();
  if (!user) return;
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  // As consultas vinculadas perdem a sala (FK onDelete set null), nunca somem.
  await db
    .delete(rooms)
    .where(and(eq(rooms.id, id), tenantFilter(user, rooms.companyId, rooms.clinicId)));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "availability.room_remove", targetType: "clinic", detail: "Removeu uma sala." },
  );
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
}
