import Link from "next/link";
import { and, count, eq, gte, lt, asc } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { STAGE_ORDER, stageLabel, apptStatusLabel, type Stage } from "@/lib/stages";

function dayBounds(d = new Date()) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}

export default async function DashboardPage() {
  const user = await requireUser();
  const { start, end } = dayBounds();

  const [todayList, patientRows, pendingRows, stageRows] = await Promise.all([
    db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        status: appointments.status,
        patientId: appointments.patientId,
        patientName: patients.name,
      })
      .from(appointments)
      .innerJoin(patients, eq(appointments.patientId, patients.id))
      .where(
        and(
          tenantFilter(user, appointments.companyId, appointments.clinicId),
          gte(appointments.startsAt, start),
          lt(appointments.startsAt, end),
        ),
      )
      .orderBy(asc(appointments.startsAt)),
    db.select({ n: count() }).from(patients).where(tenantFilter(user, patients.companyId, patients.clinicId)),
    db
      .select({ n: count() })
      .from(appointments)
      .where(and(tenantFilter(user, appointments.companyId, appointments.clinicId), eq(appointments.status, "scheduled"))),
    db
      .select({ stage: patients.stage, n: count() })
      .from(patients)
      .where(tenantFilter(user, patients.companyId, patients.clinicId))
      .groupBy(patients.stage),
  ]);

  const stageCount = (s: Stage) => stageRows.find((r) => r.stage === s)?.n ?? 0;
  const totalPatients = patientRows[0]?.n ?? 0;

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-xl font-semibold text-slate-900">Painel</h1>
      <p className="mt-1 text-sm text-slate-500">Bem-vindo, {user.name.split(" ")[0]}.</p>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Consultas hoje" value={todayList.length} />
        <Stat label="Aguardando confirmação" value={pendingRows[0]?.n ?? 0} />
        <Stat label="Pacientes" value={totalPatients} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">Agenda de hoje</h2>
            <Link href="/agenda" className="text-xs text-slate-500 hover:text-slate-900">
              ver tudo
            </Link>
          </div>
          {todayList.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-6 text-center text-sm text-slate-500">
              Sem consultas hoje.
            </div>
          ) : (
            <ul className="space-y-2">
              {todayList.map((a) => (
                <li key={a.id} className="flex items-center justify-between rounded-lg border border-slate-200 bg-white p-3">
                  <Link href={`/pacientes/${a.patientId}`} className="text-sm font-medium text-slate-800 hover:underline">
                    {a.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })} · {a.patientName}
                  </Link>
                  <span className="text-xs text-slate-400">{apptStatusLabel[a.status]}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-800">Funil</h2>
            <Link href="/funil" className="text-xs text-slate-500 hover:text-slate-900">
              abrir
            </Link>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <ul className="space-y-2">
              {STAGE_ORDER.map((s) => {
                const n = stageCount(s);
                const pct = totalPatients > 0 ? Math.round((n / totalPatients) * 100) : 0;
                return (
                  <li key={s}>
                    <div className="flex items-center justify-between text-xs text-slate-600">
                      <span>{stageLabel[s]}</span>
                      <span>{n}</span>
                    </div>
                    <div className="mt-1 h-1.5 w-full rounded bg-slate-100">
                      <div className="h-1.5 rounded bg-slate-700" style={{ width: `${pct}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5">
      <div className="text-3xl font-semibold text-slate-900">{value}</div>
      <div className="mt-1 text-sm text-slate-500">{label}</div>
    </div>
  );
}
