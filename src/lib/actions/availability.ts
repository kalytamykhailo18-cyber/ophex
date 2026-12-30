"use server";

import { z } from "zod";
import { and, eq, gte, lt, gt, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { availabilityRules, timeBlocks, users, clinics, rooms, clinicHolidays, appointments } from "@/db/schema";
import { saoPauloWallNow } from "@/lib/tz";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { withContactLock } from "@/lib/inbox/contact-lock";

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
        gte(appointments.startsAt, saoPauloWallNow()),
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

  // Impede janelas sobrepostas para o mesmo profissional no mesmo dia da semana:
  // duas janelas que se cruzam gerariam horários duplicados/conflitantes na
  // agenda. Janelas que só se encostam (ex.: 08:00–12:00 e 12:00–14:00) são ok.
  // A checagem de sobreposição + insert correm sob advisory lock por
  // profissional+dia: sem o lock, dois pedidos concorrentes para o mesmo dia
  // liam ambos "sem conflito" e inseriam janelas que se cruzam (não há índice
  // único que barre sobreposição, que não é igualdade). O segundo pedido espera
  // o primeiro comitar e então enxerga a janela recém-gravada no re-check.
  const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
  const result = await withContactLock(user.companyId, `avail:${parsed.data.doctorId}:${parsed.data.weekday}`, async (tx) => {
    const sameDay = await tx
      .select({ startMinute: availabilityRules.startMinute, endMinute: availabilityRules.endMinute })
      .from(availabilityRules)
      .where(and(eq(availabilityRules.companyId, user.companyId), eq(availabilityRules.doctorId, parsed.data.doctorId), eq(availabilityRules.weekday, parsed.data.weekday)));
    const clash = sameDay.find((r) => startMin < r.endMinute && r.startMinute < endMin);
    if (clash) return { clash } as const;

    await tx.insert(availabilityRules).values({
      companyId: user.companyId,
      clinicId: doc.clinicId,
      doctorId: parsed.data.doctorId,
      weekday: parsed.data.weekday,
      startMinute: startMin,
      endMinute: endMin,
      slotMinutes: parsed.data.slotMinutes,
    });
    return { clash: null } as const;
  });
  if (result.clash) {
    return { error: `Esta janela se sobrepõe a uma já existente (${hhmm(result.clash.startMinute)}–${hhmm(result.clash.endMinute)}). Ajuste os horários ou remova a outra janela.` };
  }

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

  // DELETE ... RETURNING: audita só quando uma janela foi DE FATO removida (id válido
  // no escopo) — espelho de deleteTimeBlock/deleteHoliday/deleteRoom, que ja gatilham
  // a trilha no RETURNING. Era o unico delete deste modulo sem o guard: um id fora do
  // escopo (0 linhas) ou um duplo-clique gravava um "Removeu uma janela de atendimento"
  // falso na trilha (artefato de conformidade).
  const removed = await db
    .delete(availabilityRules)
    .where(and(eq(availabilityRules.id, id), tenantFilter(user, availabilityRules.companyId, availabilityRules.clinicId)))
    .returning({ id: availabilityRules.id });
  if (removed[0]) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "availability.rule_remove", targetType: "professional", detail: force ? "Removeu uma janela de atendimento com consultas futuras." : "Removeu uma janela de atendimento." },
    );
  }
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
}

// Consultas (não canceladas) que se sobrepõem a um bloqueio pontual. Bloquear
// por cima de consultas já marcadas não pode acontecer em silêncio.
async function apptsOverlappingBlock(
  user: Awaited<ReturnType<typeof requireUser>>,
  doctorId: string,
  startsAt: Date,
  endsAt: Date,
): Promise<number> {
  const rows = await db
    .select({ id: appointments.id })
    .from(appointments)
    .where(
      and(
        eq(appointments.doctorId, doctorId),
        tenantFilter(user, appointments.companyId, appointments.clinicId),
        ne(appointments.status, "canceled"),
        lt(appointments.startsAt, endsAt),
        gt(appointments.endsAt, startsAt),
      ),
    );
  return rows.length;
}

// Consultas (não canceladas) marcadas num dia inteiro de uma clínica — usado
// para não declarar feriado por cima de consultas já agendadas, em silêncio.
async function apptsOnClinicDate(
  user: Awaited<ReturnType<typeof requireUser>>,
  clinicId: string,
  dayStart: Date,
  dayEnd: Date,
): Promise<number> {
  const rows = await db
    .select({ id: appointments.id })
    .from(appointments)
    .where(
      and(
        eq(appointments.clinicId, clinicId),
        tenantFilter(user, appointments.companyId, appointments.clinicId),
        ne(appointments.status, "canceled"),
        gte(appointments.startsAt, dayStart),
        lt(appointments.startsAt, dayEnd),
      ),
    );
  return rows.length;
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

  // Se já há consultas dentro deste horário, não bloqueia em silêncio: avisa
  // quantas são e exige a confirmação "Bloquear mesmo assim".
  const force = String(formData.get("force") ?? "") === "1";
  if (!force) {
    const n = await apptsOverlappingBlock(user, parsed.data.doctorId, startsAt, endsAt);
    if (n > 0) {
      return {
        error: `${n === 1 ? "1 consulta já está agendada" : `${n} consultas já estão agendadas`} dentro deste horário. Remarque ou cancele ${n === 1 ? "a consulta" : "as consultas"}, ou marque "Bloquear mesmo assim" para seguir com o bloqueio.`,
      };
    }
  }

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
    { action: "availability.block_add", targetType: "professional", targetLabel: doc.name, detail: `Bloqueou horário de ${doc.name} em ${parsed.data.date}${force ? " (por cima de consultas já agendadas)" : ""}.` },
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
  // DELETE ... RETURNING: remover um bloqueio REABRE o horário do profissional
  // (passa a ser reservável de novo) — uma mudança de disponibilidade tão
  // auditável quanto criá-lo. Antes saía sem rastro, ao contrário de addTimeBlock.
  // O RETURNING também faz a auditoria disparar só quando um bloqueio foi de fato
  // removido (id válido no escopo), com data/motivo no detalhe. startsAt é
  // flutuante (parede SP gravada como UTC), então os componentes UTC já são a
  // data de parede.
  const removed = await db
    .delete(timeBlocks)
    .where(and(eq(timeBlocks.id, id), tenantFilter(user, timeBlocks.companyId, timeBlocks.clinicId)))
    .returning({ startsAt: timeBlocks.startsAt, reason: timeBlocks.reason });
  if (removed[0]) {
    const day = removed[0].startsAt.toISOString().slice(0, 10);
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "availability.block_remove", targetType: "professional", detail: `Removeu um bloqueio de horário em ${day}${removed[0].reason ? ` (${removed[0].reason})` : ""}.` },
    );
  }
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

  // Declarar feriado fecha o dia; se já há consultas marcadas, não faz isso em
  // silêncio: avisa quantas e exige "Adicionar mesmo assim".
  const [hy, hm, hd] = parsed.data.date.split("-").map(Number);
  const dayStart = new Date(hy, hm - 1, hd, 0, 0, 0);
  const dayEnd = new Date(hy, hm - 1, hd + 1, 0, 0, 0);
  const force = String(formData.get("force") ?? "") === "1";
  if (!force) {
    const n = await apptsOnClinicDate(user, parsed.data.clinicId, dayStart, dayEnd);
    if (n > 0) {
      return {
        error: `${n === 1 ? "1 consulta já está marcada" : `${n} consultas já estão marcadas`} nesse dia. Remarque ou cancele ${n === 1 ? "a consulta" : "as consultas"}, ou marque "Adicionar mesmo assim" para declarar o feriado.`,
      };
    }
  }

  // RETURNING revela se o onConflictDoNothing de fato inseriu. Sem isto, cadastrar
  // um feriado numa data que JÁ tem feriado não inseria nada (o índice único
  // (clinic,date) barra), mas a ação auditava "Adicionou o feriado <nome>" e
  // devolvia {ok} — o toast afirmava sucesso com o NOME enviado embora o dia
  // continuasse com o OUTRO feriado (falso sucesso §52/§56: o estado final não
  // casa com o aviso). Agora recusa com o desfecho real.
  const inserted = await db
    .insert(clinicHolidays)
    .values({ companyId: user.companyId, clinicId: parsed.data.clinicId, date: parsed.data.date, name: parsed.data.name })
    .onConflictDoNothing({ target: [clinicHolidays.clinicId, clinicHolidays.date] })
    .returning({ id: clinicHolidays.id });
  if (!inserted[0]) {
    const existing = await db
      .select({ name: clinicHolidays.name })
      .from(clinicHolidays)
      .where(and(eq(clinicHolidays.companyId, user.companyId), eq(clinicHolidays.clinicId, parsed.data.clinicId), eq(clinicHolidays.date, parsed.data.date)))
      .limit(1);
    return { error: `Já existe um feriado nesse dia${existing[0]?.name ? `: ${existing[0].name}` : ""}. Remova-o antes de cadastrar outro.` };
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "availability.holiday_add", targetType: "clinic", targetLabel: clinic.name, detail: `Adicionou o feriado ${parsed.data.name} em ${parsed.data.date}${force ? " (por cima de consultas já marcadas)" : ""}.` },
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
  // DELETE ... RETURNING: remover um feriado REABRE o dia para agendamento —
  // espelho de addHoliday, que já saía auditado. Audita só quando algo foi
  // removido, com nome/data no detalhe.
  const removed = await db
    .delete(clinicHolidays)
    .where(and(eq(clinicHolidays.id, id), tenantFilter(user, clinicHolidays.companyId, clinicHolidays.clinicId)))
    .returning({ name: clinicHolidays.name, date: clinicHolidays.date });
  if (removed[0]) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "availability.holiday_remove", targetType: "clinic", detail: `Removeu o feriado ${removed[0].name} em ${removed[0].date}.` },
    );
  }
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
  // DELETE ... RETURNING: audita só quando uma sala foi DE FATO removida (id válido
  // no escopo), com o nome no detalhe — espelho de deleteHoliday/deleteTimeBlock.
  // Sem o RETURNING, um id inválido/fora do escopo (0 linhas) ou um duplo-clique
  // gravava um evento falso "Removeu uma sala" na trilha (artefato de conformidade).
  const removed = await db
    .delete(rooms)
    .where(and(eq(rooms.id, id), tenantFilter(user, rooms.companyId, rooms.clinicId)))
    .returning({ name: rooms.name });
  if (removed[0]) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "availability.room_remove", targetType: "clinic", detail: `Removeu a sala ${removed[0].name}.` },
    );
  }
  revalidatePath("/configuracoes/disponibilidade");
  revalidatePath("/agenda");
}
