import Link from "next/link";
import { and, asc, eq, gte, isNull, lt, ne } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, clinics, users, rooms, services, appointmentWaitlist } from "@/db/schema";
import type { ApptStatus } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { apptStatusLabel, apptStatusBadge } from "@/lib/stages";
import { waLink, confirmationMessage } from "@/lib/whatsapp";
import { freeSlots } from "@/lib/availability";
import { waitlistCount } from "@/lib/waitlist";
import AppointmentForm from "@/components/AppointmentForm";
import AutofocusHashTarget from "@/components/ui/AutofocusHashTarget";
import DateNav from "@/components/agenda/DateNav";
import LinkPending from "@/components/ui/LinkPending";
import ApptActions from "@/components/agenda/ApptActions";
import AgendaFilters from "@/components/agenda/AgendaFilters";
import AgendaGrid from "@/components/agenda/AgendaGrid";
import PageHeader from "@/components/PageHeader";
import { IconCalendar, IconPhone } from "@/components/icons";
import { saoPauloWallNow } from "@/lib/tz";

const UUID_RE = /^[0-9a-f-]{36}$/i;

function parseDate(s?: string) {
  if (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    if (!Number.isNaN(dt.getTime())) return dt;
  }
  // Sem data na URL, abre no "hoje" do fuso da clínica (SP), não no dia do
  // servidor (UTC): entre 21h e 23h59 de SP o servidor já virou o dia e a agenda
  // abriria amanhã. saoPauloWallNow traz os dígitos de parede de SP.
  const now = saoPauloWallNow();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}
function toISODate(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function dayBounds(d: Date) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}
// Semana de segunda a domingo que contém a data selecionada.
function weekBounds(d: Date) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  const dow = (start.getDay() + 6) % 7; // 0 = segunda
  start.setDate(start.getDate() - dow);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  return { start, end };
}
type AgendaView = "day" | "week" | "professional" | "grade";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
// checkInAt é um instante REAL (new Date() na chegada), não a parede flutuante da
// consulta: formata no fuso da clínica (SP), senão num servidor UTC o "Chegou"
// sairia ~3h adiantado. Horários de consulta (startsAt/endsAt) seguem flutuantes
// via hhmm — não trocar.
const hhmmReal = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

// Situações oferecidas no filtro e na legenda de cores (spec §376).
const STATUS_LEGEND: { value: ApptStatus; label: string }[] = (
  ["scheduled", "confirmed", "pending_payment", "done", "no_show", "canceled"] as ApptStatus[]
).map((value) => ({ value, label: apptStatusLabel[value] }));

// Only offer status transitions that make sense from the current state. A
// pending-payment slot can only be canceled, or confirmed by management as an
// override (it otherwise confirms on the payment webhook).
function actionsFor(status: ApptStatus, isManagement: boolean): { status: ApptStatus; label: string; icon?: boolean; danger?: boolean }[] {
  switch (status) {
    case "scheduled":
      return [
        { status: "confirmed", label: "Confirmar", icon: true },
        { status: "done", label: "Concluir" },
        { status: "no_show", label: "Faltou" },
        { status: "canceled", label: "Cancelar", danger: true },
      ];
    case "pending_payment":
      return [
        ...(isManagement ? [{ status: "confirmed" as ApptStatus, label: "Confirmar manualmente", icon: true }] : []),
        { status: "canceled", label: "Cancelar", danger: true },
      ];
    case "confirmed":
      return [
        { status: "done", label: "Concluir", icon: true },
        { status: "no_show", label: "Faltou" },
        { status: "canceled", label: "Cancelar", danger: true },
      ];
    case "no_show":
    case "canceled":
      return [{ status: "scheduled", label: "Reabrir" }];
    case "done":
      return [];
  }
}

export const metadata = { title: "Agenda" };

export default async function AgendaPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string; paciente?: string; espera?: string; view?: string; prof?: string; room?: string; service?: string; status?: string; slot?: string; slotdoc?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "agenda.view");
  const { date, paciente, espera, view: viewParam, prof, room, service, status: statusParam, slot, slotdoc } = await searchParams;
  const view: AgendaView = viewParam === "week" || viewParam === "professional" || viewParam === "grade" ? viewParam : "day";

  // Filtros (spec §376): profissional / sala / serviço / situação. Ids validados
  // só pelo formato; o tenantFilter garante o escopo, então um id inválido só
  // não devolve nada. Situação validada contra o enum.
  const fProf = prof && UUID_RE.test(prof) ? prof : undefined;
  const fRoom = room && UUID_RE.test(room) ? room : undefined;
  const fService = service && UUID_RE.test(service) ? service : undefined;
  const fStatus = statusParam && (apptStatusLabel as Record<string, string>)[statusParam] ? (statusParam as ApptStatus) : undefined;
  const filterConds = [
    fProf ? eq(appointments.doctorId, fProf) : undefined,
    fRoom ? eq(appointments.roomId, fRoom) : undefined,
    fService ? eq(appointments.serviceId, fService) : undefined,
    fStatus ? eq(appointments.status, fStatus) : undefined,
  ].filter(Boolean);
  const filtersActive = Boolean(fProf || fRoom || fService || fStatus);
  // Querystring dos filtros ativos, para preservar ao trocar de visão / navegar datas.
  const filterQs = [
    fProf ? `&prof=${fProf}` : "",
    fRoom ? `&room=${fRoom}` : "",
    fService ? `&service=${fService}` : "",
    fStatus ? `&status=${fStatus}` : "",
  ].join("");

  const selected = parseDate(date);
  const selISO = toISODate(selected);
  // "Hoje" no fuso da clínica (SP), não no do servidor (UTC): entre 21h e 23h59
  // de SP o servidor já virou o dia e, comparado a selISO (que já abre no hoje de
  // SP), o isToday daria falso — some o "Hoje ·" do subtítulo e o botão/destaque
  // "Hoje" do DateNav apontaria para amanhã. Mesmo cálculo de dígitos de parede
  // que o default de parseDate usa, para baterem.
  const spNow = saoPauloWallNow();
  const todayISO = toISODate(new Date(spNow.getFullYear(), spNow.getMonth(), spNow.getDate()));
  const isToday = selISO === todayISO;
  const step = view === "week" ? 7 : 1;
  const prevISO = toISODate(new Date(selected.getFullYear(), selected.getMonth(), selected.getDate() - step));
  const nextISO = toISODate(new Date(selected.getFullYear(), selected.getMonth(), selected.getDate() + step));
  // A faixa consultada depende da visão: a semana inteira para "week", senão o dia.
  const { start, end } = view === "week" ? weekBounds(selected) : dayBounds(selected);

  const isManagement = user.role === "owner" || user.role === "admin" || user.role === "manager";
  const isOwnerAdmin = user.role === "owner" || user.role === "admin";

  const [list, patientOpts, doctors, roomOpts, serviceOpts] = await Promise.all([
    db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
        status: appointments.status,
        reason: appointments.reason,
        checkInAt: appointments.checkInAt,
        doctorId: appointments.doctorId,
        patientName: patients.name,
        patientPhone: patients.phone,
        clinicName: clinics.name,
        doctorName: users.name,
        doctorColor: users.agendaColor,
        roomName: rooms.name,
        serviceName: services.name,
      })
      .from(appointments)
      .innerJoin(patients, eq(appointments.patientId, patients.id))
      .innerJoin(clinics, eq(appointments.clinicId, clinics.id))
      .leftJoin(users, eq(appointments.doctorId, users.id))
      .leftJoin(rooms, eq(appointments.roomId, rooms.id))
      .leftJoin(services, eq(appointments.serviceId, services.id))
      .where(
        and(
          tenantFilter(user, appointments.companyId, appointments.clinicId),
          gte(appointments.startsAt, start),
          lt(appointments.startsAt, end),
          ...filterConds,
        ),
      )
      .orderBy(asc(appointments.startsAt)),
    db
      .select({ id: patients.id, name: patients.name })
      .from(patients)
      // Seletor de novo agendamento: só contatos ativos. Arquivado e anonimizado (LGPD)
      // não recebem novas consultas (consistente com canBook da ficha e com o funil);
      // a server action também recusa anonimizado por POST direto.
      .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt), ne(patients.lgpdStatus, "anonymized")))
      .orderBy(asc(patients.name)),
    db
      .select({ id: users.id, name: users.name, color: users.agendaColor })
      .from(users)
      .where(and(eq(users.companyId, user.companyId), eq(users.role, "doctor"), eq(users.active, true), tenantFilter(user, users.companyId, users.clinicId)))
      .orderBy(asc(users.name)),
    db
      .select({ id: rooms.id, name: rooms.name })
      .from(rooms)
      .where(and(eq(rooms.active, true), tenantFilter(user, rooms.companyId, rooms.clinicId)))
      .orderBy(asc(rooms.name)),
    db
      .select({ id: services.id, name: services.name, prepayRule: services.prepayRule })
      .from(services)
      .where(and(eq(services.companyId, user.companyId), eq(services.active, true)))
      .orderBy(asc(services.name)),
  ]);

  // Horários livres por profissional no dia (motor de disponibilidade, 14.8).
  const slotsByDoctor: Record<string, { iso: string; label: string }[]> = {};
  for (const d of doctors) {
    slotsByDoctor[d.id] = await freeSlots(user, { doctorId: d.id, date: selected });
  }

  // Contagem da fila de espera (badge no cabeçalho).
  const waiting = await waitlistCount(user);

  // Encaixe da lista de espera: quando a agenda é aberta com ?espera=<id>, pré-
  // preenche o paciente/profissional/serviço da entrada que ainda aguarda.
  let prefill: { patientId?: string; doctorId?: string; serviceId?: string; waitlistId?: string; waitlistName?: string; slotIso?: string } = {};
  if (espera && /^[0-9a-f-]{36}$/i.test(espera)) {
    const w = await db
      .select({ id: appointmentWaitlist.id, patientId: appointmentWaitlist.patientId, doctorId: appointmentWaitlist.doctorId, serviceId: appointmentWaitlist.serviceId, name: patients.name })
      .from(appointmentWaitlist)
      .innerJoin(patients, eq(appointmentWaitlist.patientId, patients.id))
      .where(and(eq(appointmentWaitlist.id, espera), eq(appointmentWaitlist.status, "waiting"), tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId)))
      .limit(1);
    if (w[0]) {
      prefill = { patientId: w[0].patientId, doctorId: w[0].doctorId ?? undefined, serviceId: w[0].serviceId ?? undefined, waitlistId: w[0].id, waitlistName: w[0].name };
    }
  } else if (paciente && /^[0-9a-f-]{36}$/i.test(paciente) && patientOpts.some((p) => p.id === paciente)) {
    prefill = { patientId: paciente };
  }
  // Clique em horário livre na grade: prefixa profissional + horário no formulário.
  if (slotdoc && UUID_RE.test(slotdoc) && doctors.some((d) => d.id === slotdoc) && slot) {
    prefill.doctorId = slotdoc;
    if (slotsByDoctor[slotdoc]?.some((s) => s.iso === slot)) prefill.slotIso = slot;
  }

  const dateStr = cap(selected.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" }));
  const confirmed = list.filter((a) => a.status === "confirmed").length;
  const pending = list.filter((a) => a.status === "scheduled").length;

  // Dados derivados por visão.
  type Appt = (typeof list)[number];
  const { start: weekStart } = weekBounds(selected);
  const weekDays = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(weekStart);
    d.setDate(d.getDate() + i);
    return d;
  });
  const byDay: Record<string, Appt[]> = {};
  for (const a of list) {
    const k = toISODate(a.startsAt);
    (byDay[k] ??= []).push(a);
  }
  // Agrupamento por profissional (visão do dia selecionado). Com o filtro de
  // profissional ativo, só a coluna daquele profissional aparece.
  const doctorGroups = doctors
    .filter((d) => !fProf || d.id === fProf)
    .map((d) => ({ name: d.name, appts: list.filter((a) => a.doctorName === d.name), free: slotsByDoctor[d.id]?.length ?? 0 }));
  const noDoctorAppts = list.filter((a) => !a.doctorName);

  const shortFmt = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
  const weekEndLabel = shortFmt(weekDays[6]);
  const subtitle = view === "week"
    ? `Semana de ${shortFmt(weekDays[0])} a ${weekEndLabel}`
    : isToday ? `Hoje · ${dateStr}` : dateStr;

  // Cartão compacto para as colunas das visões semana e profissional.
  const compactCard = (a: Appt) => {
    const closed = a.status === "done" || a.status === "canceled";
    return (
      <Link key={a.id} href={`/agenda/${a.id}`} className={`group/appt block rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs shadow-[0_1px_1px_rgba(16,29,54,0.04)] transition-all duration-150 ease-out hover:-translate-y-px hover:border-brand hover:shadow-[var(--shadow-card)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 focus-visible:ring-offset-canvas active:translate-y-0 ${closed ? "opacity-60" : ""}`}>
        <div className="flex items-center justify-between gap-1">
          <span className="font-semibold text-ink transition-colors group-hover/appt:text-brand">{hhmm(a.startsAt)}</span>
          <span className={`badge ${apptStatusBadge[a.status]} text-[10px]`}>{apptStatusLabel[a.status]}</span>
        </div>
        <div className="mt-0.5 truncate font-medium text-ink" title={a.patientName}>{a.patientName}</div>
        {a.serviceName ? <div className="truncate text-faint" title={a.serviceName}>{a.serviceName}</div> : null}
      </Link>
    );
  };

  return (
    <div>
      <PageHeader Icon={IconCalendar} iconColor="#2563eb" title="Agenda" subtitle={subtitle}>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {isOwnerAdmin ? (
            <Link href="/configuracoes/profissionais" className="btn btn-sm btn-outline">Profissionais</Link>
          ) : null}
          {isManagement ? (
            <>
              <Link href="/configuracoes/servicos" className="btn btn-sm btn-outline">Serviços</Link>
              <Link href="/configuracoes/disponibilidade" className="btn btn-sm btn-outline">Disponibilidade</Link>
            </>
          ) : null}
          <Link href="/agenda/espera" className="btn btn-sm btn-outline">
            Lista de espera{waiting > 0 ? <span className="ml-1 rounded-full bg-brand px-1.5 text-[11px] font-semibold text-white">{waiting}</span> : null}
          </Link>
          <div className="vtabs" role="tablist" aria-label="Visão da agenda">
            {([["day", "Dia"], ["grade", "Grade"], ["week", "Semana"], ["professional", "Profissional"]] as const).map(([v, label]) => (
              <Link
                key={v}
                href={`/agenda?date=${selISO}${v === "day" ? "" : `&view=${v}`}${filterQs}`}
                role="tab"
                aria-selected={view === v}
                className="vtab"
              >
                {label}
                {view === v ? null : <LinkPending />}
              </Link>
            ))}
          </div>
          <DateNav date={selISO} prev={prevISO} next={nextISO} today={todayISO} isToday={isToday} view={view} extra={filterQs} />
        </div>
      </PageHeader>

      <AgendaFilters
        date={selISO}
        view={view}
        prof={fProf}
        room={fRoom}
        service={fService}
        status={fStatus}
        doctors={doctors}
        rooms={roomOpts}
        services={serviceOpts.map((s) => ({ id: s.id, name: s.name }))}
        statuses={STATUS_LEGEND}
      />

      {/* day summary + color legend */}
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted">
        <span className="badge badge-muted">{list.length} {list.length === 1 ? "consulta" : "consultas"}</span>
        {pending > 0 ? <span className="badge badge-warn"><span className="dot" /> {pending} a confirmar</span> : null}
        {confirmed > 0 ? <span className="badge badge-success"><span className="dot" /> {confirmed} confirmada{confirmed === 1 ? "" : "s"}</span> : null}
        <span className="ml-auto flex flex-wrap items-center gap-2 text-xs text-faint" aria-label="Legenda de situações">
          {STATUS_LEGEND.map((s) => (
            <span key={s.value} className={`badge ${apptStatusBadge[s.value]} text-[10px]`}><span className="dot" /> {s.label}</span>
          ))}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {view === "grade" ? (
            <AgendaGrid
              date={selISO}
              view="grade"
              filterQs={filterQs}
              doctors={doctors.filter((d) => !fProf || d.id === fProf)}
              appts={list}
              slotsByDoctor={slotsByDoctor}
            />
          ) : view === "week" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {weekDays.map((d) => {
                const k = toISODate(d);
                const dayAppts = (byDay[k] ?? []).slice().sort((a, b) => (a.startsAt < b.startsAt ? -1 : 1));
                const isSel = k === selISO;
                return (
                  <div key={k} className={`card card-pad ${isSel ? "ring-1 ring-brand" : ""}`}>
                    <Link href={`/agenda?date=${k}`} className="group/day -mx-1 -mt-1 mb-2 flex items-center justify-between gap-1 rounded-lg border border-line bg-surface-2 px-2 py-1 transition-colors hover:border-brand hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 focus-visible:ring-offset-canvas">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-brand">{cap(d.toLocaleDateString("pt-BR", { weekday: "short" }))}</div>
                        <div className="text-[11px] text-faint">{shortFmt(d)}</div>
                      </div>
                      <span className="shrink-0 text-brand transition-transform group-hover/day:translate-x-0.5" aria-hidden>›</span>
                    </Link>
                    <div className="space-y-1.5">
                      {dayAppts.length === 0 ? <p className="text-[11px] text-faint">—</p> : dayAppts.map((a) => compactCard(a))}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : view === "professional" ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {doctorGroups.length === 0 ? (
                <div className="empty col-span-full">
                  <IconCalendar className="mb-2 h-6 w-6 text-faint" />
                  <p className="text-sm font-medium text-ink">Nenhum profissional com agenda</p>
                </div>
              ) : (
                <>
                  {doctorGroups.map((g) => (
                    <div key={g.name} className="card card-pad">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-ink">{g.name}</span>
                        <span className="badge badge-muted text-[10px]">{g.free} {g.free === 1 ? "vaga" : "vagas"}</span>
                      </div>
                      <div className="space-y-1.5">
                        {g.appts.length === 0 ? <p className="text-[11px] text-faint">Sem consultas neste dia</p> : g.appts.map((a) => compactCard(a))}
                      </div>
                    </div>
                  ))}
                  {noDoctorAppts.length > 0 ? (
                    <div className="card card-pad">
                      <div className="mb-2 text-sm font-semibold text-ink">Sem profissional</div>
                      <div className="space-y-1.5">{noDoctorAppts.map((a) => compactCard(a))}</div>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          ) : list.length === 0 ? (
            <div className="empty">
              <IconCalendar className="mb-2 h-6 w-6 text-faint" />
              {filtersActive ? (
                <>
                  <p className="text-sm font-medium text-ink">Nenhuma consulta com esses filtros</p>
                  <p className="mt-1 text-xs text-muted">Ajuste ou <Link href={`/agenda?date=${selISO}${view === "day" ? "" : `&view=${view}`}`} className="link">limpe os filtros</Link> para ver todas as consultas do dia.</p>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-ink">
                    {isToday ? "Nenhuma consulta para hoje" : "Nenhuma consulta neste dia"}
                  </p>
                  <p className="mt-1 text-xs text-muted">Agende uma consulta no formulário ao lado.</p>
                </>
              )}
            </div>
          ) : (
            <ul className="stagger space-y-3">
              {list.map((a) => {
                const canConfirmWa = a.status === "scheduled" || a.status === "confirmed";
                const link = canConfirmWa
                  ? waLink(
                      a.patientPhone,
                      confirmationMessage({ patientName: a.patientName, clinicName: a.clinicName, startsAt: a.startsAt }),
                    )
                  : "";
                const acts = actionsFor(a.status, isManagement);
                const closed = a.status === "done" || a.status === "canceled";
                return (
                  <li key={a.id} className={`card card-pad ${closed ? "opacity-70" : ""}`}>
                    <div className="flex items-start gap-4">
                      <div className="flex w-16 shrink-0 flex-col items-center rounded-xl bg-brand-50 py-2 text-brand">
                        <span className="text-base font-bold leading-none">{hhmm(a.startsAt)}</span>
                        <span className="mt-1 text-[11px] text-muted">{hhmm(a.endsAt ?? new Date(a.startsAt.getTime() + 30 * 60 * 1000))}</span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{a.patientName}</span>
                          <span className={`badge ${apptStatusBadge[a.status]}`}><span className="dot" /> {apptStatusLabel[a.status]}</span>
                          {a.checkInAt ? <span className="badge badge-success"><span className="dot" /> Chegou {hhmmReal(a.checkInAt)}</span> : null}
                        </div>
                        {a.serviceName || a.reason ? (
                          <div className="mt-0.5 text-sm text-muted">
                            {a.serviceName ? <span className="font-medium text-ink">{a.serviceName}</span> : null}
                            {a.serviceName && a.reason ? " · " : ""}
                            {a.reason ?? ""}
                          </div>
                        ) : null}
                        <div className="mt-0.5 flex items-center gap-1.5 text-xs text-faint">
                          {a.doctorName ? <span className="inline-block h-2 w-2 rounded-full" style={{ backgroundColor: a.doctorColor ?? "#22385D" }} aria-hidden /> : null}
                          <span>
                            {a.clinicName}
                            {a.doctorName ? ` · ${a.doctorName}` : " · sem profissional"}
                            {a.roomName ? ` · ${a.roomName}` : ""}
                          </span>
                        </div>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <Link href={`/agenda/${a.id}`} className="btn btn-sm btn-outline">Detalhes</Link>
                          {link ? (
                            <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa">
                              <IconPhone className="h-4 w-4" /> Confirmar por WhatsApp
                            </a>
                          ) : null}
                          <ApptActions
                            id={a.id}
                            patientName={a.patientName}
                            timeLabel={`${shortFmt(a.startsAt)} às ${hhmm(a.startsAt)}`}
                            acts={acts}
                            canCheckIn={(a.status === "scheduled" || a.status === "confirmed") && !a.checkInAt}
                          />
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div id="novo" className="scroll-mt-24">
          <AutofocusHashTarget id="novo" />
          <AppointmentForm key={`${selISO}-${prefill.slotIso ?? ""}`} patients={patientOpts} doctors={doctors} rooms={roomOpts} services={serviceOpts} slotsByDoctor={slotsByDoctor} dateLabel={dateStr} initialPatientId={prefill.patientId} initialDoctorId={prefill.doctorId} initialServiceId={prefill.serviceId} initialSlotIso={prefill.slotIso} waitlistId={prefill.waitlistId} waitlistName={prefill.waitlistName} />
        </div>
      </div>
    </div>
  );
}
