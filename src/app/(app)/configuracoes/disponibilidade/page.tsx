import Link from "next/link";
import { redirect } from "next/navigation";
import { and, asc, eq, gte, ne, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { users, availabilityRules, timeBlocks, clinics, rooms, clinicHolidays, appointments } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { saoPauloWallNow } from "@/lib/tz";
import { freeSlots, clinicRules } from "@/lib/availability";
import PageHeader from "@/components/PageHeader";
import {
  RuleForm,
  BlockForm,
  ClinicRulesForm,
  HolidayForm,
  RoomForm,
  RuleDeleteButton,
} from "@/components/configuracoes/AvailabilityForms";
import { deleteTimeBlock, deleteHoliday, deleteRoom } from "@/lib/actions/availability";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FilterSubmit } from "@/components/ui/FilterSubmit";

export const metadata = { title: "Disponibilidade" };

const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const WD_SHORT = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
const minuteLabel = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

function parseDate(s?: string): Date {
  if (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    if (!Number.isNaN(dt.getTime())) return dt;
  }
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}
const toISODate = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export default async function DisponibilidadePage({
  searchParams,
}: {
  searchParams: Promise<{ doctor?: string; date?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "agenda.view");
  // Configurar disponibilidade é ação de gestão (spec 14.8).
  if (!(user.role === "owner" || user.role === "admin" || user.role === "manager")) {
    redirect("/sem-permissao");
  }

  const { doctor, date } = await searchParams;

  const doctors = await db
    .select({ id: users.id, name: users.name, clinicId: users.clinicId })
    .from(users)
    .where(and(eq(users.companyId, user.companyId), eq(users.role, "doctor"), eq(users.active, true), tenantFilter(user, users.companyId, users.clinicId)))
    .orderBy(asc(users.name));

  if (doctors.length === 0) {
    return (
      <div>
        <PageHeader title="Disponibilidade" subtitle="Horários de atendimento dos profissionais.">
          <Link href="/agenda" className="btn btn-outline">Voltar à agenda</Link>
        </PageHeader>
        <p className="card card-pad text-sm text-muted">Nenhum profissional cadastrado ainda.</p>
      </div>
    );
  }

  const selected = doctors.find((d) => d.id === doctor) ?? doctors[0];
  const selectedId = selected.id;
  const clinicId = selected.clinicId;
  const previewDate = parseDate(date);

  // A clínica do profissional ancora as regras de clínica, feriados e salas.
  const [clinicRow] = clinicId
    ? await db.select({ name: clinics.name }).from(clinics).where(and(eq(clinics.id, clinicId), tenantFilter(user, clinics.companyId, clinics.id))).limit(1)
    : [undefined];
  const settings = clinicId ? await clinicRules(user, clinicId) : { bookingHorizonDays: 60, minNoticeMinutes: 0, bufferMinutes: 0 };

  const [rules, blocks, futureAppts, holidays, roomList] = await Promise.all([
    db
      .select({ id: availabilityRules.id, weekday: availabilityRules.weekday, startMinute: availabilityRules.startMinute, endMinute: availabilityRules.endMinute, slotMinutes: availabilityRules.slotMinutes })
      .from(availabilityRules)
      .where(and(eq(availabilityRules.doctorId, selectedId), tenantFilter(user, availabilityRules.companyId, availabilityRules.clinicId)))
      .orderBy(asc(availabilityRules.weekday), asc(availabilityRules.startMinute)),
    db
      .select({ id: timeBlocks.id, startsAt: timeBlocks.startsAt, endsAt: timeBlocks.endsAt, reason: timeBlocks.reason, source: timeBlocks.source })
      .from(timeBlocks)
      .where(and(eq(timeBlocks.doctorId, selectedId), gte(timeBlocks.endsAt, saoPauloWallNow()), tenantFilter(user, timeBlocks.companyId, timeBlocks.clinicId)))
      .orderBy(asc(timeBlocks.startsAt)),
    db
      .select({ startsAt: appointments.startsAt, status: appointments.status })
      .from(appointments)
      .where(and(eq(appointments.doctorId, selectedId), gte(appointments.startsAt, saoPauloWallNow()), tenantFilter(user, appointments.companyId, appointments.clinicId))),
    clinicId
      ? db.select({ id: clinicHolidays.id, date: clinicHolidays.date, name: clinicHolidays.name }).from(clinicHolidays).where(and(eq(clinicHolidays.clinicId, clinicId), tenantFilter(user, clinicHolidays.companyId, clinicHolidays.clinicId))).orderBy(asc(clinicHolidays.date))
      : Promise.resolve([]),
    clinicId
      ? db.select({ id: rooms.id, name: rooms.name, active: rooms.active }).from(rooms).where(and(eq(rooms.clinicId, clinicId), tenantFilter(user, rooms.companyId, rooms.clinicId))).orderBy(asc(rooms.name))
      : Promise.resolve([]),
  ]);

  // Consultas futuras (não canceladas) por sala da clínica: a sala é da clínica
  // e pode ser usada por qualquer profissional, então a contagem é por clínica,
  // não pelo profissional selecionado. Alimenta o aviso ao remover uma sala.
  const roomUsageRows = clinicId
    ? await db
        .select({ roomId: appointments.roomId, n: sql<number>`count(*)::int` })
        .from(appointments)
        .where(and(eq(appointments.clinicId, clinicId), isNotNull(appointments.roomId), gte(appointments.startsAt, saoPauloWallNow()), ne(appointments.status, "canceled"), tenantFilter(user, appointments.companyId, appointments.clinicId)))
        .groupBy(appointments.roomId)
    : [];
  const roomFuture = new Map<string, number>(roomUsageRows.map((r) => [r.roomId as string, r.n]));

  // Consultas futuras que cada janela sustenta (para a remoção com confirmação).
  const conflictsFor = (weekday: number, startMinute: number, endMinute: number) =>
    futureAppts.filter((a) => {
      if (a.status === "canceled") return false;
      if (a.startsAt.getDay() !== weekday) return false;
      const mm = a.startsAt.getHours() * 60 + a.startsAt.getMinutes();
      return mm >= startMinute && mm < endMinute;
    }).length;

  const rulesByDay = WEEKDAYS.map((_, wd) => rules.filter((r) => r.weekday === wd));
  const today = parseDate(undefined);
  const todayHolidays = new Set(holidays.map((h) => h.date));
  const futureHolidays = holidays.filter((h) => h.date >= toISODate(today));

  // Week grid preview: resulting bookable slots for the next 7 days.
  const weekDays = Array.from({ length: 7 }, (_, i) => new Date(previewDate.getFullYear(), previewDate.getMonth(), previewDate.getDate() + i));
  const weekPreview = await Promise.all(
    weekDays.map(async (d) => ({
      date: d,
      iso: toISODate(d),
      holiday: todayHolidays.has(toISODate(d)),
      slots: await freeSlots(user, { doctorId: selectedId, date: d }),
    })),
  );

  return (
    <div className="stagger">
      <PageHeader title="Disponibilidade" subtitle="Defina quando e onde cada profissional atende.">
        <Link href="/agenda" className="btn btn-outline">Voltar à agenda</Link>
      </PageHeader>

      {/* Professional + preview-date picker (native GET, no JS needed) */}
      <form method="get" className="mb-5 flex flex-wrap items-end gap-3">
        <div>
          <label htmlFor="doctor" className="label">Profissional</label>
          <select id="doctor" name="doctor" defaultValue={selectedId} className="select">
            {doctors.map((d) => (<option key={d.id} value={d.id}>{d.name}</option>))}
          </select>
        </div>
        <div>
          <label htmlFor="date" className="label">Pré-visualizar a partir de</label>
          <input id="date" name="date" type="date" defaultValue={toISODate(previewDate)} className="input" />
        </div>
        <FilterSubmit className="btn btn-outline" pendingLabel="Carregando...">Ver</FilterSubmit>
        {clinicRow ? <span className="pb-2 text-xs text-faint">Clínica: {clinicRow.name}</span> : null}
      </form>

      {/* Clinic-wide booking rules */}
      {clinicId ? (
        <div className="card card-pad mb-5">
          <h2 className="section-title mb-1">Regras de agendamento da clínica</h2>
          <p className="mb-3 text-xs text-muted">Valem para a agenda e o agendamento online desta clínica.</p>
          <ClinicRulesForm clinicId={clinicId} horizonDays={settings.bookingHorizonDays} minNoticeMinutes={settings.minNoticeMinutes} bufferMinutes={settings.bufferMinutes} />
        </div>
      ) : (
        <p className="card card-pad mb-5 text-sm text-muted">Este profissional não está vinculado a uma clínica, então as regras de clínica, feriados e salas não se aplicam.</p>
      )}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-5">
          {/* Weekly working hours */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Horários semanais</h2>
            <ul className="divide-y divide-line">
              {WEEKDAYS.map((w, wd) => (
                <li key={wd} className="flex items-start justify-between gap-4 py-2.5">
                  <span className="w-24 shrink-0 text-sm font-medium text-ink">{w}</span>
                  <div className="flex flex-1 flex-wrap gap-2">
                    {rulesByDay[wd].length === 0 ? (
                      <span className="text-sm text-faint">Não atende</span>
                    ) : (
                      rulesByDay[wd].map((r) => (
                        <span key={r.id} className="inline-flex items-center gap-1.5 rounded-lg bg-surface-2 px-2 py-1 text-xs text-ink">
                          {minuteLabel(r.startMinute)}–{minuteLabel(r.endMinute)} · {r.slotMinutes}min
                          <RuleDeleteButton id={r.id} conflicts={conflictsFor(r.weekday, r.startMinute, r.endMinute)} />
                        </span>
                      ))
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-faint">Um intervalo no meio do dia (ex.: almoço) é só deixar uma lacuna entre duas janelas.</p>
            <div className="mt-4 border-t border-line pt-4">
              <RuleForm doctorId={selectedId} />
            </div>
          </div>

          {/* One-off blocks / time off */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Bloqueios e folgas</h2>
            {blocks.length === 0 ? (
              <p className="text-sm text-faint">Nenhum bloqueio futuro.</p>
            ) : (
              <ul className="space-y-2">
                {blocks.map((bk) => (
                  <li key={bk.id} data-block-source={bk.source} className="flex items-center justify-between gap-3 rounded-lg bg-surface-2 px-3 py-2">
                    <span className="text-sm text-ink">
                      {bk.startsAt.toLocaleDateString("pt-BR")} · {bk.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}–{bk.endsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                      {bk.reason ? ` · ${bk.reason}` : ""}
                      {bk.source === "google_calendar" ? <span className="badge badge-muted ml-2 text-[9px]">Google Agenda</span> : null}
                    </span>
                    {bk.source === "google_calendar" ? (
                      // Bloqueio espelhado da agenda externa: gerenciado no Google, não aqui.
                      <span className="text-[11px] text-faint">sincronizado</span>
                    ) : (
                      <form action={deleteTimeBlock} className="inline">
                        <input type="hidden" name="id" value={bk.id} />
                        <SubmitButton aria-label="Remover bloqueio" className="rounded px-1 leading-none text-faint transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-danger" pendingLabel="×">×</SubmitButton>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 border-t border-line pt-4">
              <BlockForm doctorId={selectedId} />
            </div>
          </div>
        </div>

        {/* Week grid preview of resulting bookable slots */}
        <div>
          <div className="card card-pad">
            <h2 className="section-title mb-1">Prévia da semana</h2>
            <p className="mb-3 text-xs text-muted">Encaixes livres resultantes, já com regras, feriados e bloqueios.</p>
            <ul className="space-y-2">
              {weekPreview.map((d) => (
                <li key={d.iso} className="rounded-lg bg-surface-2 px-3 py-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium text-ink">{WD_SHORT[d.date.getDay()]} {d.date.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}</span>
                    <span className="text-xs text-muted">
                      {d.holiday ? "Feriado" : d.slots.length === 0 ? "Sem encaixes" : `${d.slots.length} encaixe${d.slots.length === 1 ? "" : "s"}`}
                    </span>
                  </div>
                  {!d.holiday && d.slots.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {d.slots.slice(0, 6).map((s) => (
                        <span key={s.iso} className="rounded bg-brand-50 px-1.5 py-0.5 text-[11px] font-medium text-brand">{s.label}</span>
                      ))}
                      {d.slots.length > 6 ? <span className="px-1 py-0.5 text-[11px] text-faint">+{d.slots.length - 6}</span> : null}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* Holidays + rooms */}
      {clinicId ? (
        <div className="stagger-cards mt-5 grid gap-5 lg:grid-cols-2">
          <div className="card card-pad">
            <h2 className="section-title mb-3">Feriados da clínica</h2>
            {futureHolidays.length === 0 ? (
              <p className="text-sm text-faint">Nenhum feriado cadastrado.</p>
            ) : (
              <ul className="space-y-2">
                {futureHolidays.map((h) => (
                  <li key={h.id} className="flex items-center justify-between gap-3 rounded-lg bg-surface-2 px-3 py-2">
                    <span className="text-sm text-ink">{h.date.split("-").reverse().join("/")} · {h.name}</span>
                    <ConfirmSubmitButton
                      action={deleteHoliday}
                      fields={{ id: h.id }}
                      triggerLabel="×"
                      triggerClassName="rounded px-1 leading-none text-faint transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-danger"
                      triggerProps={{ "aria-label": `Remover feriado ${h.name}` }}
                      title="Remover este feriado?"
                      description={
                        <>
                          O feriado <strong>{h.date.split("-").reverse().join("/")} · {h.name}</strong> será removido e essa data volta a aceitar agendamento online.
                        </>
                      }
                      confirmLabel="Remover feriado"
                      successMessage="Feriado removido."
                    />
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-4 border-t border-line pt-4">
              <HolidayForm clinicId={clinicId} />
            </div>
          </div>

          <div className="card card-pad">
            <h2 className="section-title mb-3">Salas</h2>
            {roomList.length === 0 ? (
              <p className="text-sm text-faint">Nenhuma sala cadastrada.</p>
            ) : (
              <ul className="space-y-2">
                {roomList.map((rm) => {
                  const future = roomFuture.get(rm.id) ?? 0;
                  return (
                  <li key={rm.id} className="flex items-center justify-between gap-3 rounded-lg bg-surface-2 px-3 py-2">
                    <span className="text-sm text-ink">
                      {rm.name}
                      {future > 0 ? <span className="ml-2 text-xs text-faint">{future} consulta(s) futura(s)</span> : null}
                    </span>
                    <ConfirmSubmitButton
                      action={deleteRoom}
                      fields={{ id: rm.id }}
                      triggerLabel="×"
                      triggerClassName="rounded px-1 leading-none text-faint transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-danger"
                      triggerProps={{ "aria-label": `Remover sala ${rm.name}` }}
                      title="Remover esta sala?"
                      description={
                        future > 0 ? (
                          <>
                            A sala <strong>{rm.name}</strong> será removida.{" "}
                            <strong>{future} consulta(s) futura(s)</strong> marcada(s) nela não são apagadas, mas ficam sem sala e precisarão ser realocadas na agenda.
                          </>
                        ) : (
                          <>
                            A sala <strong>{rm.name}</strong> será removida. Nenhuma consulta futura usa esta sala.
                          </>
                        )
                      }
                      confirmLabel="Remover sala"
                      successMessage="Sala removida."
                    />
                  </li>
                  );
                })}
              </ul>
            )}
            <div className="mt-4 border-t border-line pt-4">
              <RoomForm clinicId={clinicId} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
