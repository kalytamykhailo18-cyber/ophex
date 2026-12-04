import Link from "next/link";
import { and, count, eq, gte, lt, asc, sum } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, payments } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import {
  STAGE_ORDER,
  stageLabel,
  stageBar,
  apptStatusLabel,
  apptStatusBadge,
  type Stage,
} from "@/lib/stages";
import { brl } from "@/lib/format";
import PageHeader from "@/components/PageHeader";
import {
  IconCalendar,
  IconClock,
  IconUsers,
  IconWallet,
  IconPlus,
  IconChevron,
} from "@/components/icons";

function dayBounds(d = new Date()) {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start, end };
}
function monthStart(d = new Date()) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export default async function DashboardPage() {
  const user = await requireUser();
  const { start, end } = dayBounds();

  const [todayList, patientRows, pendingRows, stageRows, revenueRows] = await Promise.all([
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
    db
      .select({ total: sum(payments.amountCents) })
      .from(payments)
      .where(
        and(
          tenantFilter(user, payments.companyId, payments.clinicId),
          eq(payments.status, "paid"),
          gte(payments.createdAt, monthStart()),
        ),
      ),
  ]);

  const stageCount = (s: Stage) => stageRows.find((r) => r.stage === s)?.n ?? 0;
  const totalPatients = patientRows[0]?.n ?? 0;
  const maxStage = Math.max(1, ...STAGE_ORDER.map((s) => stageCount(s)));
  const revenue = Number(revenueRows[0]?.total ?? 0);

  return (
    <div>
      <PageHeader title={`Olá, ${user.name.split(" ")[0]}`} subtitle="Resumo do dia e do funil da clínica.">
        <Link href="/pacientes" className="btn btn-sm btn-outline">
          <IconUsers className="h-4 w-4" /> Pacientes
        </Link>
        <Link href="/agenda" className="btn btn-sm btn-primary">
          <IconPlus className="h-4 w-4" /> Nova consulta
        </Link>
      </PageHeader>

      <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Consultas hoje" value={todayList.length} tone="brand" Icon={IconCalendar} />
        <Stat label="Aguardando confirmação" value={pendingRows[0]?.n ?? 0} tone="warn" Icon={IconClock} />
        <Stat label="Pacientes" value={totalPatients} tone="accent" Icon={IconUsers} />
        <Stat label="Receita no mês" value={brl(revenue)} tone="success" Icon={IconWallet} />
      </div>

      <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-5">
        {/* Agenda de hoje */}
        <div className="card lg:col-span-3">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h2 className="text-sm font-semibold text-ink">Agenda de hoje</h2>
            <Link href="/agenda" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:gap-1.5">
              Ver agenda <IconChevron className="h-3.5 w-3.5" />
            </Link>
          </div>
          {todayList.length === 0 ? (
            <div className="p-5">
              <div className="empty">
                <IconCalendar className="mb-2 h-6 w-6 text-faint" />
                <p className="text-sm font-medium text-ink">Nenhuma consulta para hoje</p>
                <p className="mt-1 text-xs text-muted">As consultas do dia aparecem aqui assim que forem agendadas.</p>
              </div>
            </div>
          ) : (
            <ul className="divide-y divide-line">
              {todayList.map((a) => (
                <li key={a.id} className="flex items-center gap-3 px-5 py-3">
                  <div className="flex w-14 shrink-0 flex-col items-center">
                    <span className="text-sm font-bold text-ink">
                      {a.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                    </span>
                  </div>
                  <span className="avatar">{initials(a.patientName)}</span>
                  <Link
                    href={`/pacientes/${a.patientId}`}
                    className="min-w-0 flex-1 truncate text-sm font-medium text-ink hover:text-brand"
                  >
                    {a.patientName}
                  </Link>
                  <span className={`badge ${apptStatusBadge[a.status]}`}>
                    <span className="dot" /> {apptStatusLabel[a.status]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Funil */}
        <div className="card lg:col-span-2">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h2 className="text-sm font-semibold text-ink">Funil de pacientes</h2>
            <Link href="/funil" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:gap-1.5">
              Abrir <IconChevron className="h-3.5 w-3.5" />
            </Link>
          </div>
          <ul className="space-y-3.5 p-5">
            {STAGE_ORDER.map((s) => {
              const n = stageCount(s);
              const pct = Math.round((n / maxStage) * 100);
              return (
                <li key={s}>
                  <div className="mb-1.5 flex items-center justify-between text-xs">
                    <span className="font-medium text-ink">{stageLabel[s]}</span>
                    <span className="font-semibold text-muted">{n}</span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-brand-50">
                    <div className={`h-2 rounded-full ${stageBar[s]}`} style={{ width: `${Math.max(pct, n > 0 ? 8 : 0)}%` }} />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}

const toneMap = {
  brand: "bg-brand-50 text-brand",
  warn: "bg-warn-50 text-warn",
  accent: "bg-accent-50 text-accent",
  success: "bg-success-50 text-success",
} as const;

function Stat({
  label,
  value,
  tone,
  Icon,
}: {
  label: string;
  value: number | string;
  tone: keyof typeof toneMap;
  Icon: (p: { className?: string }) => React.ReactNode;
}) {
  return (
    <div className="card card-hover card-pad">
      <div className="flex items-start justify-between">
        <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${toneMap[tone]}`}>
          <Icon className="h-5 w-5" />
        </span>
      </div>
      <div className="mt-3 font-display text-[28px] font-bold leading-none tracking-tight text-ink">{value}</div>
      <div className="mt-1.5 text-sm text-muted">{label}</div>
    </div>
  );
}
