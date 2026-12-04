import { and, count, eq, gte, lt } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";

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

  const [todayRows, patientRows, pendingRows] = await Promise.all([
    db
      .select({ n: count() })
      .from(appointments)
      .where(
        and(
          tenantFilter(user, appointments.companyId, appointments.clinicId),
          gte(appointments.startsAt, start),
          lt(appointments.startsAt, end),
        ),
      ),
    db
      .select({ n: count() })
      .from(patients)
      .where(tenantFilter(user, patients.companyId, patients.clinicId)),
    db
      .select({ n: count() })
      .from(appointments)
      .where(
        and(
          tenantFilter(user, appointments.companyId, appointments.clinicId),
          eq(appointments.status, "scheduled"),
        ),
      ),
  ]);

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="text-xl font-semibold text-slate-900">Painel</h1>
      <p className="mt-1 text-sm text-slate-500">
        Bem-vindo, {user.name.split(" ")[0]}.
      </p>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Consultas hoje" value={todayRows[0]?.n ?? 0} />
        <Stat label="Aguardando confirmação" value={pendingRows[0]?.n ?? 0} />
        <Stat label="Pacientes" value={patientRows[0]?.n ?? 0} />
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
