import "server-only";
import { and, eq, gt, gte, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  appointments,
  availabilityRules,
  timeBlocks,
  clinics,
  clinicHolidays,
  rooms,
  type ApptStatus,
} from "@/db/schema";
import { tenantFilter, type TenantScope } from "@/lib/guard";
import { saoPauloWallNow, saoPauloCalendarDateUtc } from "@/lib/tz";

export const DEFAULT_DURATION_MIN = 30;

export type Slot = { iso: string; label: string };

// "Agora" NO MESMO referencial flutuante dos horários da agenda. Os horários
// (slots e appointments.startsAt) são "parede da clínica gravada como UTC": o
// processo roda em UTC e um horário de parede 14:00 em Brasília fica gravado como
// 14:00Z. Comparar esses valores com Date.now() (instante UTC real) adianta o
// corte de "passado"/antecedência mínima em ~3h (o offset de SP) e, com isso,
// esconde na grade e recusa no envio horários do MESMO dia que ainda estão no
// futuro (toda a faixa da manhã). Converte o instante real para o referencial de
// parede de Brasília (robusto a horário de verão via spOffsetMinutes) antes de
// comparar. Espelha o que tz.ts já faz para as fronteiras de mês/dia dos relatórios.
function floatingNowMs(): number {
  return saoPauloWallNow().getTime();
}
// Meia-noite flutuante da data-calendário de HOJE em Brasília (= meia-noite UTC
// dessa data), para o horizonte de agendamento casar com o "hoje" da clínica e
// não com o do fuso do servidor (que vira o dia ~3h cedo perto da meia-noite SP).
function floatingTodayStartMs(): number {
  return saoPauloCalendarDateUtc().getTime();
}
export type ClinicRules = { bookingHorizonDays: number; minNoticeMinutes: number; bufferMinutes: number };

function dayStart(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}
function overlaps(aS: number, aE: number, bS: number, bE: number): boolean {
  return aS < bE && bS < aE;
}
function minuteLabel(m: number): string {
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}
function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// pt-BR de uma duração em minutos para as mensagens de antecedência mínima.
export function noticeLabel(min: number): string {
  if (min % 1440 === 0) { const d = min / 1440; return `${d} ${d === 1 ? "dia" : "dias"}`; }
  if (min % 60 === 0) { const h = min / 60; return `${h} ${h === 1 ? "hora" : "horas"}`; }
  return `${min} ${min === 1 ? "minuto" : "minutos"}`;
}

type Busy = { s: number; e: number };

// Regras de agendamento da clínica. Valores seguros por omissão para quando a
// clínica ainda não existe no escopo (não deveria acontecer em uso normal).
export async function clinicRules(user: TenantScope, clinicId: string): Promise<ClinicRules> {
  const rows = await db
    .select({
      bookingHorizonDays: clinics.bookingHorizonDays,
      minNoticeMinutes: clinics.minNoticeMinutes,
      bufferMinutes: clinics.bufferMinutes,
    })
    .from(clinics)
    .where(and(eq(clinics.id, clinicId), tenantFilter(user, clinics.companyId, clinics.id)))
    .limit(1);
  return rows[0] ?? { bookingHorizonDays: 60, minNoticeMinutes: 0, bufferMinutes: 0 };
}

async function holidayOn(user: TenantScope, clinicId: string, date: Date): Promise<string | null> {
  const rows = await db
    .select({ name: clinicHolidays.name })
    .from(clinicHolidays)
    .where(
      and(
        eq(clinicHolidays.clinicId, clinicId),
        eq(clinicHolidays.date, isoDate(date)),
        tenantFilter(user, clinicHolidays.companyId, clinicHolidays.clinicId),
      ),
    )
    .limit(1);
  return rows[0]?.name ?? null;
}

async function busyFor(user: TenantScope, doctorId: string, base: Date, excludeApptId?: string): Promise<{ appts: Busy[]; blocks: Busy[] }> {
  const dayEnd = new Date(base);
  dayEnd.setDate(dayEnd.getDate() + 1);

  // Um profissional é UMA pessoa: suas consultas e bloqueios ocupam o mesmo
  // horário físico independentemente da clínica. Em empresas com mais de uma
  // unidade, um médico que atende em duas clínicas não pode ser agendado nas duas
  // ao mesmo instante. Por isso a ocupação do médico é por EMPRESA (chaveada no
  // doctorId global), não restrita à clínica da reserva — senão a grade de uma
  // unidade ignoraria a consulta que ele já tem na outra (overbooking entre
  // clínicas). A sala, por ser recurso de uma clínica, segue em roomBusy pelo
  // roomId. Em empresa de clínica única o conjunto é idêntico (todas as consultas
  // do médico já são da mesma clínica), então não há mudança de comportamento ali.
  const apptsScope = eq(appointments.companyId, user.companyId);
  const blocksScope = eq(timeBlocks.companyId, user.companyId);
  const appts = await db
    .select({ id: appointments.id, startsAt: appointments.startsAt, endsAt: appointments.endsAt, status: appointments.status })
    .from(appointments)
    .where(
      and(
        eq(appointments.doctorId, doctorId),
        gte(appointments.startsAt, base),
        lt(appointments.startsAt, dayEnd),
        apptsScope,
      ),
    );

  const blocks = await db
    .select({ startsAt: timeBlocks.startsAt, endsAt: timeBlocks.endsAt })
    .from(timeBlocks)
    .where(
      and(
        eq(timeBlocks.doctorId, doctorId),
        lt(timeBlocks.startsAt, dayEnd),
        gt(timeBlocks.endsAt, base),
        blocksScope,
      ),
    );

  return {
    appts: appts
      // Num reagendamento, a própria consulta movida não pode contar como conflito
      // consigo mesma (espelho do roomBusy): sem isto, mover para um horário que
      // encosta no slot atual — ou dentro do buffer — seria recusado por engano.
      .filter((a) => a.status !== "canceled" && a.id !== excludeApptId)
      .map((a) => ({ s: a.startsAt.getTime(), e: (a.endsAt ?? new Date(a.startsAt.getTime() + DEFAULT_DURATION_MIN * 60000)).getTime() })),
    blocks: blocks.map((b) => ({ s: b.startsAt.getTime(), e: b.endsAt.getTime() })),
  };
}

// Consultas que ocupam uma sala num dia (para o conflito de sala, spec 14.8).
async function roomBusy(user: TenantScope, roomId: string, base: Date, excludeApptId?: string): Promise<Busy[]> {
  const dayEnd = new Date(base);
  dayEnd.setDate(dayEnd.getDate() + 1);
  const rows = await db
    .select({ id: appointments.id, startsAt: appointments.startsAt, endsAt: appointments.endsAt, status: appointments.status })
    .from(appointments)
    .where(
      and(
        eq(appointments.roomId, roomId),
        gte(appointments.startsAt, base),
        lt(appointments.startsAt, dayEnd),
        tenantFilter(user, appointments.companyId, appointments.clinicId),
      ),
    );
  return rows
    .filter((a) => a.status !== "canceled" && a.id !== excludeApptId)
    .map((a) => ({ s: a.startsAt.getTime(), e: (a.endsAt ?? new Date(a.startsAt.getTime() + DEFAULT_DURATION_MIN * 60000)).getTime() }));
}

// Free bookable slots for a professional on a given day, derived from their
// weekly availability rules minus existing appointments, blocks, past time,
// clinic holidays, the booking window (min notice / horizon) and buffers.
export async function freeSlots(
  user: TenantScope,
  opts: { doctorId: string; date: Date; durationMin?: number },
): Promise<Slot[]> {
  const base = dayStart(opts.date);
  const weekday = base.getDay();

  const rules = await db
    .select()
    .from(availabilityRules)
    .where(
      and(
        eq(availabilityRules.doctorId, opts.doctorId),
        eq(availabilityRules.weekday, weekday),
        tenantFilter(user, availabilityRules.companyId, availabilityRules.clinicId),
      ),
    );
  if (rules.length === 0) return [];

  const clinicId = rules[0].clinicId;
  if (await holidayOn(user, clinicId, base)) return [];

  const settings = await clinicRules(user, clinicId);
  const bufferMs = settings.bufferMinutes * 60000;
  const earliest = floatingNowMs() + settings.minNoticeMinutes * 60000;
  const horizonEnd = floatingTodayStartMs() + (settings.bookingHorizonDays + 1) * 86400000;

  const { appts, blocks } = await busyFor(user, opts.doctorId, base);
  const seen = new Set<number>();
  const slots: Slot[] = [];

  for (const r of rules) {
    // Os horários são oferecidos na grade do profissional (slotMinutes), mas
    // validados pela DURAÇÃO REAL do serviço quando informada (spec 7.0 "nenhum
    // encaixe impossível"): um serviço de 60min numa grade de 30min não pode ser
    // oferecido num horário que não comporta os 60min (fim da janela ou colado em
    // outra consulta, já com o buffer) — senão o checkBooking recusaria no envio.
    const dur = opts.durationMin && opts.durationMin > 0 ? opts.durationMin : r.slotMinutes;
    for (let m = r.startMinute; m + dur <= r.endMinute; m += r.slotMinutes) {
      const s = base.getTime() + m * 60000;
      const e = s + dur * 60000;
      if (s < earliest) continue;
      if (s >= horizonEnd) continue;
      if (seen.has(s)) continue; // regras sobrepostas: um horário aparece uma vez só
      if (appts.some((b) => overlaps(s, e, b.s - bufferMs, b.e + bufferMs))) continue;
      if (blocks.some((b) => overlaps(s, e, b.s, b.e))) continue;
      seen.add(s);
      slots.push({ iso: new Date(s).toISOString(), label: minuteLabel(m) });
    }
  }
  slots.sort((a, b) => (a.iso < b.iso ? -1 : 1));
  return slots;
}

// Executor da transação do Drizzle (mesma superfície de query que `db`).
export type BookingTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Serializa, por PROFISSIONAL, a seção crítica "re-checar disponibilidade +
// gravar a consulta". checkBooking é só leitura; entre ele e o INSERT havia uma
// janela em que dois pedidos para o mesmo horário passavam ambos (double-booking,
// spec 7.0). Aqui abrimos UMA transação e pegamos um advisory lock do Postgres
// chaveado pelo médico (liberado no fim da transação): um segundo pedido para o
// mesmo profissional espera o primeiro comitar e então o checkBooking já enxerga
// a consulta recém-gravada e recusa. Todos os caminhos de escrita de consulta
// (agenda interna, recorrência, online, remarcações, assistente de IA) passam por
// aqui, então o lock cobre a corrida inteira. A seção crítica deve conter APENAS
// o re-check + o insert/update da consulta — nunca chamadas externas lentas
// (cobrança, calendário, CAPI), que ficam fora para não segurar o lock.
//
// Quando a consulta usa SALA, o lock por profissional não basta: a sala é um
// recurso COMPARTILHADO entre profissionais, e dois médicos diferentes marcando a
// MESMA sala no mesmo horário pegam locks distintos (booking:<médico> diferentes),
// então ambos passam pelo roomBusy (nenhum enxerga o insert do outro, ainda não
// comitado) e gravam — sala com dois pacientes ao mesmo tempo. Por isso, havendo
// sala, pegamos TAMBÉM um advisory lock por sala (room:<id>), sempre na ordem fixa
// profissional→sala. Ordem fixa em todos os caminhos = sem deadlock: uma consulta
// tem exatamente um profissional e no máximo uma sala, então duas transações que
// disputam os dois mesmos locks os adquirem na mesma ordem (nunca invertida). Só a
// agenda interna atribui sala; os demais caminhos (online, IA, remanejamento)
// passam roomId null e mantêm o comportamento anterior.
export async function withDoctorBookingLock<T>(
  doctorId: string,
  roomId: string | null | undefined,
  fn: (tx: BookingTx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`booking:${doctorId}`}, 0))`);
    if (roomId) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`room:${roomId}`}, 0))`);
    }
    return fn(tx);
  });
}

// Validate a proposed booking. Returns a specific pt-BR reason when invalid so
// the agenda never shows a generic error (spec 7.0 "no impossible bookings").
export async function checkBooking(
  user: TenantScope,
  opts: { doctorId: string; startsAt: Date; durationMin?: number; roomId?: string | null; excludeApptId?: string },
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const duration = opts.durationMin ?? DEFAULT_DURATION_MIN;
  const start = opts.startsAt;
  if (Number.isNaN(start.getTime())) return { ok: false, reason: "Data e hora inválidas." };
  if (start.getTime() < floatingNowMs()) return { ok: false, reason: "Não é possível agendar no passado." };

  const base = dayStart(start);
  const weekday = base.getDay();
  const startMin = Math.round((start.getTime() - base.getTime()) / 60000);
  const endMin = startMin + duration;

  const rules = await db
    .select()
    .from(availabilityRules)
    .where(
      and(
        eq(availabilityRules.doctorId, opts.doctorId),
        eq(availabilityRules.weekday, weekday),
        tenantFilter(user, availabilityRules.companyId, availabilityRules.clinicId),
      ),
    );
  if (rules.length === 0) return { ok: false, reason: "O profissional não atende neste dia." };

  const clinicId = rules[0].clinicId;
  const holiday = await holidayOn(user, clinicId, base);
  if (holiday) return { ok: false, reason: `A clínica não atende neste feriado: ${holiday}.` };

  const settings = await clinicRules(user, clinicId);
  if (start.getTime() < floatingNowMs() + settings.minNoticeMinutes * 60000) {
    return { ok: false, reason: `É necessário agendar com no mínimo ${noticeLabel(settings.minNoticeMinutes)} de antecedência.` };
  }
  const horizonEnd = floatingTodayStartMs() + (settings.bookingHorizonDays + 1) * 86400000;
  if (start.getTime() >= horizonEnd) {
    return { ok: false, reason: `A clínica só permite agendar até ${settings.bookingHorizonDays} dias à frente.` };
  }

  const insideWindow = rules.some((r) => r.startMinute <= startMin && r.endMinute >= endMin);
  if (!insideWindow) return { ok: false, reason: "Horário fora da agenda de atendimento do profissional." };

  const { appts, blocks } = await busyFor(user, opts.doctorId, base, opts.excludeApptId);
  const bufferMs = settings.bufferMinutes * 60000;
  const s = start.getTime();
  const e = s + duration * 60000;
  if (appts.some((b) => overlaps(s, e, b.s - bufferMs, b.e + bufferMs))) {
    return {
      ok: false,
      reason: settings.bufferMinutes > 0
        ? `O horário conflita com outra consulta ou com o intervalo de ${noticeLabel(settings.bufferMinutes)} entre atendimentos.`
        : "O profissional já tem uma consulta nesse horário.",
    };
  }
  if (blocks.some((b) => overlaps(s, e, b.s, b.e))) return { ok: false, reason: "Horário bloqueado na agenda do profissional." };

  if (opts.roomId) {
    const busy = await roomBusy(user, opts.roomId, base, opts.excludeApptId);
    if (busy.some((b) => overlaps(s, e, b.s, b.e))) {
      const r = await db
        .select({ name: rooms.name })
        .from(rooms)
        .where(and(eq(rooms.id, opts.roomId), tenantFilter(user, rooms.companyId, rooms.clinicId)))
        .limit(1);
      return { ok: false, reason: `A sala ${r[0]?.name ?? ""} já está ocupada nesse horário.`.replace("  ", " ") };
    }
  }

  return { ok: true };
}

// Allowed status transitions. "pending_payment -> confirmed" is an override that
// only management may do manually (otherwise it confirms on the payment webhook).
export const VALID_TRANSITIONS: Record<ApptStatus, ApptStatus[]> = {
  scheduled: ["confirmed", "done", "no_show", "canceled"],
  pending_payment: ["confirmed", "canceled"],
  confirmed: ["done", "no_show", "canceled"],
  done: [],
  canceled: ["scheduled"],
  no_show: ["scheduled"],
};
