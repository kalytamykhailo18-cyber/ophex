import { and, asc, eq, gte, lt } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, clinics } from "@/db/schema";
import type { ApptStatus } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { apptStatusLabel, apptStatusBadge } from "@/lib/stages";
import { waLink, confirmationMessage } from "@/lib/whatsapp";
import { setAppointmentStatus } from "@/lib/actions/appointments";
import AppointmentForm from "@/components/AppointmentForm";
import PageHeader from "@/components/PageHeader";
import { IconCalendar, IconPhone, IconCheck } from "@/components/icons";

function dayBounds(d = new Date()) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}
function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export default async function AgendaPage() {
  const user = await requireUser();
  const { start, end } = dayBounds();

  const [list, patientOpts] = await Promise.all([
    db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        status: appointments.status,
        reason: appointments.reason,
        patientName: patients.name,
        patientPhone: patients.phone,
        clinicName: clinics.name,
      })
      .from(appointments)
      .innerJoin(patients, eq(appointments.patientId, patients.id))
      .innerJoin(clinics, eq(appointments.clinicId, clinics.id))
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
  ]);

  const dateStr = cap(new Date().toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" }));

  return (
    <div>
      <PageHeader title="Agenda" subtitle={dateStr} />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {list.length === 0 ? (
            <div className="empty">
              <IconCalendar className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhuma consulta para hoje</p>
              <p className="mt-1 text-xs text-muted">Agende a primeira consulta no formulário ao lado.</p>
            </div>
          ) : (
            <ul className="stagger space-y-3">
              {list.map((a) => {
                const link = waLink(
                  a.patientPhone,
                  confirmationMessage({ patientName: a.patientName, clinicName: a.clinicName, startsAt: a.startsAt }),
                );
                return (
                  <li key={a.id} className="card card-pad">
                    <div className="flex items-start gap-4">
                      <div className="flex w-16 shrink-0 flex-col items-center rounded-xl bg-brand-50 py-2 text-brand">
                        <span className="text-base font-bold leading-none">
                          {a.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-ink">{a.patientName}</span>
                          <span className={`badge ${apptStatusBadge[a.status]}`}><span className="dot" /> {apptStatusLabel[a.status]}</span>
                        </div>
                        {a.reason ? <div className="mt-0.5 text-sm text-muted">{a.reason}</div> : null}
                        <div className="mt-0.5 text-xs text-faint">{a.clinicName}</div>

                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          {link ? (
                            <a href={link} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa">
                              <IconPhone className="h-4 w-4" /> Confirmar por WhatsApp
                            </a>
                          ) : null}
                          <StatusButton id={a.id} status="confirmed" label="Confirmar" icon />
                          <StatusButton id={a.id} status="done" label="Concluir" />
                          <StatusButton id={a.id} status="no_show" label="Faltou" />
                          <StatusButton id={a.id} status="canceled" label="Cancelar" danger />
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
          <AppointmentForm patients={patientOpts} />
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
