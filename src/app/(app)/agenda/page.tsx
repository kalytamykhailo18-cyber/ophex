import Link from "next/link";
import { and, asc, eq, gte, lt } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, clinics, users, rooms, services } from "@/db/schema";
import type { ApptStatus } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { apptStatusLabel, apptStatusBadge } from "@/lib/stages";
import { waLink, confirmationMessage } from "@/lib/whatsapp";
import { setAppointmentStatus } from "@/lib/actions/appointments";
import { freeSlots } from "@/lib/availability";
import AppointmentForm from "@/components/AppointmentForm";
import DateNav from "@/components/agenda/DateNav";
import PageHeader from "@/components/PageHeader";
import { IconCalendar, IconPhone, IconCheck } from "@/components/icons";

function parseDate(s?: string) {
  if (s && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    if (!Number.isNaN(dt.getTime())) return dt;
  }
  const now = new Date();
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
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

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

export default async function AgendaPage({
  searchParams,
}: {
  searchParams: Promise<{ date?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "agenda.view");
  const { date } = await searchParams;

  const selected = parseDate(date);
  const selISO = toISODate(selected);
  const todayISO = toISODate(new Date());
  const isToday = selISO === todayISO;
  const prevISO = toISODate(new Date(selected.getFullYear(), selected.getMonth(), selected.getDate() - 1));
  const nextISO = toISODate(new Date(selected.getFullYear(), selected.getMonth(), selected.getDate() + 1));
  const { start, end } = dayBounds(selected);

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
        ),
      )
      .orderBy(asc(appointments.startsAt)),
    db
      .select({ id: patients.id, name: patients.name })
      .from(patients)
      .where(tenantFilter(user, patients.companyId, patients.clinicId))
      .orderBy(asc(patients.name)),
    db
      .select({ id: users.id, name: users.name })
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

  const dateStr = cap(selected.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" }));
  const confirmed = list.filter((a) => a.status === "confirmed").length;
  const pending = list.filter((a) => a.status === "scheduled").length;
  const subtitle = isToday ? `Hoje · ${dateStr}` : dateStr;

  return (
    <div>
      <PageHeader title="Agenda" subtitle={subtitle}>
        <div className="flex items-center gap-2">
          {isOwnerAdmin ? (
            <Link href="/configuracoes/profissionais" className="btn btn-sm btn-outline">Profissionais</Link>
          ) : null}
          {isManagement ? (
            <>
              <Link href="/configuracoes/servicos" className="btn btn-sm btn-outline">Serviços</Link>
              <Link href="/configuracoes/disponibilidade" className="btn btn-sm btn-outline">Disponibilidade</Link>
            </>
          ) : null}
          <DateNav date={selISO} prev={prevISO} next={nextISO} today={todayISO} isToday={isToday} />
        </div>
      </PageHeader>

      {/* day summary */}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-muted">
        <span className="badge badge-muted">{list.length} {list.length === 1 ? "consulta" : "consultas"}</span>
        {pending > 0 ? <span className="badge badge-warn"><span className="dot" /> {pending} a confirmar</span> : null}
        {confirmed > 0 ? <span className="badge badge-success"><span className="dot" /> {confirmed} confirmada{confirmed === 1 ? "" : "s"}</span> : null}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {list.length === 0 ? (
            <div className="empty">
              <IconCalendar className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">
                {isToday ? "Nenhuma consulta para hoje" : "Nenhuma consulta neste dia"}
              </p>
              <p className="mt-1 text-xs text-muted">Agende uma consulta no formulário ao lado.</p>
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
                          {acts.map((act) => (
                            <StatusButton key={act.status} id={a.id} status={act.status} label={act.label} icon={act.icon} danger={act.danger} />
                          ))}
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div>
          <AppointmentForm key={selISO} patients={patientOpts} doctors={doctors} rooms={roomOpts} services={serviceOpts} slotsByDoctor={slotsByDoctor} dateLabel={dateStr} />
        </div>
      </div>
    </div>
  );
}

function StatusButton({
  id,
  status,
  label,
  icon,
  danger,
}: {
  id: string;
  status: ApptStatus;
  label: string;
  icon?: boolean;
  danger?: boolean;
}) {
  return (
    <form action={setAppointmentStatus}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <button type="submit" className={`btn btn-sm ${danger ? "btn-danger-ghost" : "btn-outline"}`}>
        {icon ? <IconCheck className="h-4 w-4" /> : null}
        {label}
      </button>
    </form>
  );
}
