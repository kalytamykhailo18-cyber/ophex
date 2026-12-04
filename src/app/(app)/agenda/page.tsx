import { and, asc, eq, gte, lt } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, clinics } from "@/db/schema";
import type { ApptStatus } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { waLink, confirmationMessage } from "@/lib/whatsapp";
import { setAppointmentStatus } from "@/lib/actions/appointments";
import AppointmentForm from "@/components/AppointmentForm";

const statusInfo: Record<ApptStatus, { label: string; cls: string }> = {
  scheduled: { label: "Agendada", cls: "bg-amber-100 text-amber-800" },
  confirmed: { label: "Confirmada", cls: "bg-green-100 text-green-800" },
  done: { label: "Concluída", cls: "bg-slate-200 text-slate-700" },
  canceled: { label: "Cancelada", cls: "bg-red-100 text-red-700" },
  no_show: { label: "Faltou", cls: "bg-red-100 text-red-700" },
};

function dayBounds(d = new Date()) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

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

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-xl font-semibold text-slate-900">Agenda de hoje</h1>
      <p className="mt-1 text-sm text-slate-500">
        {new Date().toLocaleDateString("pt-BR", {
          weekday: "long",
          day: "2-digit",
          month: "long",
        })}
      </p>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {list.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              Nenhuma consulta para hoje.
            </div>
          ) : (
            <ul className="space-y-3">
              {list.map((a) => {
                const info = statusInfo[a.status];
                const link = waLink(
                  a.patientPhone,
                  confirmationMessage({
                    patientName: a.patientName,
                    clinicName: a.clinicName,
                    startsAt: a.startsAt,
                  }),
                );
                return (
                  <li
                    key={a.id}
                    className="rounded-xl border border-slate-200 bg-white p-4"
                  >
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-slate-900">
                            {a.startsAt.toLocaleTimeString("pt-BR", {
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                          <span className="text-sm text-slate-700">{a.patientName}</span>
                        </div>
                        {a.reason ? (
                          <div className="mt-0.5 text-xs text-slate-500">{a.reason}</div>
                        ) : null}
                        <div className="mt-1 text-xs text-slate-400">{a.clinicName}</div>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${info.cls}`}
                      >
                        {info.label}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      {link ? (
                        <a
                          href={link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-lg bg-green-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-green-700"
                        >
                          Confirmar por WhatsApp
                        </a>
                      ) : null}
                      <StatusButton id={a.id} status="confirmed" label="Confirmada" />
                      <StatusButton id={a.id} status="done" label="Concluída" />
                      <StatusButton id={a.id} status="no_show" label="Faltou" />
                      <StatusButton id={a.id} status="canceled" label="Cancelar" />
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
}: {
  id: string;
  status: ApptStatus;
  label: string;
}) {
  return (
    <form action={setAppointmentStatus}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={status} />
      <button
        type="submit"
        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
      >
        {label}
      </button>
    </form>
  );
}
