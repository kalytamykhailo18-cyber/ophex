import Link from "next/link";
import { and, count, eq, gte, lt, asc, sum, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, payments, tasks } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { setAppointmentStatus } from "@/lib/actions/appointments";
import {
  apptStatusLabel,
  apptStatusBadge,
} from "@/lib/stages";
import type { ApptStatus } from "@/db/schema";
import { brl } from "@/lib/format";
import { OPEN_TASK_STATUSES } from "@/lib/tasks";
import { getClinicalAlerts, alertCounts } from "@/lib/clinical-alerts";
import { resolveDashboard } from "@/lib/dashboard-server";
import { getDefaultPipeline, listStages } from "@/lib/pipelines-server";
import { colorDot } from "@/lib/pipelines";
import type { TileKey } from "@/lib/dashboard";
import PageHeader from "@/components/PageHeader";
import PlatformUpdates from "@/components/PlatformUpdates";
import { SubmitButton } from "@/components/ui/SubmitButton";
import {
  IconCalendar,
  IconClock,
  IconUsers,
  IconWallet,
  IconPlus,
  IconChevron,
  IconCheck,
  IconActivity,
  IconGrid,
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
const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

export default async function DashboardPage() {
  const user = await requireUser();
  await requireCap(user, "dashboard.view");
  const now = new Date();
  const { start, end } = dayBounds(now);

  // §14.5: ordem dos blocos resolvida (pessoal → padrão do papel → sistema), já
  // filtrada pelas permissões de quem está logado.
  const tiles = await resolveDashboard(user);
  const need = new Set<TileKey>(tiles);

  const [todayList, patientRows, pendingRows, stageRows, revenueRows, taskRows] = await Promise.all([
    db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        endsAt: appointments.endsAt,
        status: appointments.status,
        reason: appointments.reason,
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
    db
      .select({ n: count() })
      .from(tasks)
      .where(and(tenantFilter(user, tasks.companyId, tasks.clinicId), eq(tasks.assigneeId, user.id), inArray(tasks.status, OPEN_TASK_STATUSES))),
  ]);

  const stageCountByKey = (k: string) => stageRows.find((r) => r.stage === k)?.n ?? 0;
  const totalPatients = patientRows[0]?.n ?? 0;
  const revenue = Number(revenueRows[0]?.total ?? 0);
  const openTasks = taskRows[0]?.n ?? 0;

  // Funil do painel usa as etapas do funil padrão configurado (§14.4).
  const def = need.has("funnel") ? await getDefaultPipeline(user) : null;
  const funnelStages = def ? await listStages(user, def.id, { activeOnly: true }) : [];
  const maxStage = Math.max(1, ...funnelStages.map((s) => stageCountByKey(s.key)));

  // Context for the stat tiles (keeps the dashboard dense and scannable).
  const confirmedToday = todayList.filter((a) => a.status === "confirmed" || a.status === "done").length;
  const toConfirm = todayList.filter((a) => a.status === "scheduled").length;
  const newLeads = stageCountByKey("lead");
  // The first appointment that still lies ahead today, to mark "next" in the list.
  const nextId =
    todayList.find((a) => (a.endsAt ?? a.startsAt) >= now && a.status !== "canceled" && a.status !== "no_show")?.id ?? null;

  // Nudge de alertas clínicos (spec 8.7 / 4.2): só para o time clínico.
  const isClinical = user.role === "doctor" || user.role === "admin" || user.role === "owner";
  const clinicalAlerts = need.has("clinical_alerts") && isClinical ? await getClinicalAlerts(user) : [];
  const clinicalCounts = alertCounts(clinicalAlerts);

  const spanClass: Record<number, string> = { 1: "", 2: "lg:col-span-2", 3: "lg:col-span-3", 4: "lg:col-span-4" };

  // Cada bloco do painel, por chave (§14.5). A ordem vem de `tiles`.
  const tileNode = (key: TileKey) => {
    switch (key) {
      case "stat_today":
        return <Stat label="Consultas hoje" value={todayList.length} hint={todayList.length ? `${confirmedToday} confirmadas` : "nada agendado"} tone="brand" Icon={IconCalendar} href="/agenda" />;
      case "stat_pending":
        return <Stat label="Aguardando confirmação" value={pendingRows[0]?.n ?? 0} hint={toConfirm ? `${toConfirm} são de hoje` : "em dia"} tone="warn" Icon={IconClock} href="/agenda" />;
      case "stat_patients":
        return <Stat label="Pacientes" value={totalPatients} hint={newLeads ? `${newLeads} novos leads` : "sem novos leads"} tone="accent" Icon={IconUsers} href="/pacientes" />;
      case "stat_revenue":
        return <Stat label="Receita no mês" value={brl(revenue)} hint="pagamentos recebidos" tone="success" Icon={IconWallet} href="/financeiro" />;
      case "stat_tasks":
        return <Stat label="Tarefas abertas" value={openTasks} hint={openTasks ? "atribuídas a você" : "nada pendente"} tone="warn" Icon={IconCheck} href="/tarefas" />;
      case "clinical_alerts":
        return <ClinicalAlertsTile count={clinicalCounts.actionNeeded} critical={clinicalCounts.critical} />;
      case "today_agenda":
        return <TodayAgenda todayList={todayList} nextId={nextId} />;
      case "funnel":
        return <FunnelTile stages={funnelStages.map((s) => ({ key: s.key, label: s.label, dot: colorDot(s.color) }))} countOf={stageCountByKey} maxStage={maxStage} />;
      default:
        return null;
    }
  };

  return (
    <div>
      <PageHeader Icon={IconGrid} iconColor="#4f46e5" title={`Olá, ${user.name.split(" ")[0]}`} subtitle="Resumo do dia e do funil da clínica.">
        <Link href="/dashboard/personalizar" className="btn btn-sm btn-ghost">
          <IconGrid className="h-4 w-4" /> Personalizar
        </Link>
        <Link href="/agenda" className="btn btn-sm btn-primary">
          <IconPlus className="h-4 w-4" /> Nova consulta
        </Link>
      </PageHeader>

      <PlatformUpdates companyId={user.companyId} role={user.role} />

      {tiles.length === 0 ? (
        <div className="card p-6 text-sm opacity-70">
          Seu painel está vazio. <Link href="/dashboard/personalizar" className="text-brand">Escolha os blocos</Link> que quer ver aqui.
        </div>
      ) : (
        <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {tiles.map((key) => (
            <div key={key} className={spanClass[tileDefSpan(key)]}>
              {tileNode(key)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// Span de cada bloco na grade de 4 colunas do painel.
function tileDefSpan(key: TileKey): number {
  switch (key) {
    case "today_agenda":
      return 3;
    case "funnel":
      return 2;
    case "clinical_alerts":
      return 4;
    default:
      return 1;
  }
}

function TodayAgenda({ todayList, nextId }: { todayList: { id: string; startsAt: Date; endsAt: Date | null; status: ApptStatus; reason: string | null; patientId: string; patientName: string }[]; nextId: string | null }) {
  return (
    <div className="card">
      <div className="flex items-center justify-between border-b border-line px-5 py-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          Agenda de hoje
          {todayList.length ? <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold text-muted">{todayList.length}</span> : null}
        </h2>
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
            <Link href="/agenda" className="btn btn-sm btn-outline mt-3"><IconPlus className="h-4 w-4" /> Agendar consulta</Link>
          </div>
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {todayList.map((a) => {
            const isNext = a.id === nextId;
            return (
              <li key={a.id} className={`group flex items-center gap-3 px-5 py-3 transition-colors hover:bg-surface-2 ${isNext ? "bg-brand-50/40" : ""}`}>
                <Link href={`/pacientes/${a.patientId}`} aria-label={`Abrir ficha de ${a.patientName}`} className="flex min-w-0 flex-1 items-center gap-3">
                  <div className="flex w-12 shrink-0 flex-col items-center">
                    <span className="text-sm font-bold leading-tight text-ink">{hhmm(a.startsAt)}</span>
                    {a.endsAt ? <span className="text-[11px] leading-tight text-faint">{hhmm(a.endsAt)}</span> : null}
                  </div>
                  <span className="avatar shrink-0">{initials(a.patientName)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-ink group-hover:text-brand">{a.patientName}</span>
                      {isNext ? <span className="shrink-0 rounded-full bg-brand px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">Agora</span> : null}
                    </div>
                    <div className="truncate text-xs text-muted">{a.reason?.trim() || "Consulta"}</div>
                  </div>
                </Link>
                <div className="flex shrink-0 items-center gap-2">
                  <QuickAction status={a.status} id={a.id} />
                  <span className={`badge ${apptStatusBadge[a.status]} hidden sm:inline-flex`}><span className="dot" /> {apptStatusLabel[a.status]}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function FunnelTile({ stages, countOf, maxStage }: { stages: { key: string; label: string; dot: string }[]; countOf: (k: string) => number; maxStage: number }) {
  return (
    <div className="card">
      <div className="flex items-center justify-between border-b border-line px-5 py-4">
        <h2 className="text-sm font-semibold text-ink">Funil de pacientes</h2>
        <Link href="/funil" className="inline-flex items-center gap-1 text-xs font-semibold text-brand hover:gap-1.5">Abrir <IconChevron className="h-3.5 w-3.5" /></Link>
      </div>
      <ul className="space-y-3.5 p-5">
        {stages.map((s) => {
          const n = countOf(s.key);
          const pct = Math.round((n / maxStage) * 100);
          return (
            <li key={s.key}>
              <Link href="/funil" className="group block">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-medium text-ink group-hover:text-brand">{s.label}</span>
                  <span className="font-semibold text-muted">{n}</span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-brand-50">
                  <div className={`h-2 rounded-full ${s.dot}`} style={{ width: `${Math.max(pct, n > 0 ? 8 : 0)}%` }} />
                </div>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ClinicalAlertsTile({ count, critical }: { count: number; critical: number }) {
  if (count === 0) {
    return (
      <div className="card card-pad flex items-center gap-2 text-sm text-muted">
        <IconActivity className="h-5 w-5 text-success" /> Sem alertas clínicos pendentes.
      </div>
    );
  }
  return (
    <Link href="/alertas" className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 ${critical > 0 ? "border-danger-50 bg-danger-50" : "border-warn-50 bg-warn-50"}`}>
      <span className="flex items-center gap-2 text-sm">
        <IconActivity className={`h-5 w-5 ${critical > 0 ? "text-danger" : "text-warn"}`} />
        <span className={`font-semibold ${critical > 0 ? "text-danger" : "text-warn"}`}>
          {count} {count === 1 ? "alerta clínico precisa" : "alertas clínicos precisam"} de ação
          {critical > 0 ? ` · ${critical} crítico${critical > 1 ? "s" : ""}` : ""}
        </span>
      </span>
      <span className="shrink-0 text-xs font-medium text-brand">Ver alertas →</span>
    </Link>
  );
}

// Inline, one-tap advance for the most likely next step on a row. Reuses the same
// server action as the agenda, so it persists and revalidates without a client island.
function QuickAction({ status, id }: { status: ApptStatus; id: string }) {
  const next: { status: ApptStatus; label: string } | null =
    status === "scheduled"
      ? { status: "confirmed", label: "Confirmar" }
      : status === "confirmed"
        ? { status: "done", label: "Concluir" }
        : null;
  if (!next) return null;
  return (
    <form action={setAppointmentStatus}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="status" value={next.status} />
      <SubmitButton className="btn btn-sm btn-outline" pendingLabel={next.label}>
        <IconCheck className="h-4 w-4" />
        <span className="hidden sm:inline">{next.label}</span>
      </SubmitButton>
    </form>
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
  hint,
  tone,
  Icon,
  href,
}: {
  label: string;
  value: number | string;
  hint?: string;
  tone: keyof typeof toneMap;
  Icon: (p: { className?: string }) => React.ReactNode;
  href?: string;
}) {
  const body = (
    <>
      <div className="flex items-start justify-between">
        <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${toneMap[tone]}`}>
          <Icon className="h-5 w-5" />
        </span>
      </div>
      <div className="mt-3 font-display text-2xl font-bold leading-none tracking-tight text-ink sm:text-[28px]">{value}</div>
      <div className="mt-1.5 text-sm text-muted">{label}</div>
      {hint ? <div className="mt-0.5 text-xs text-faint">{hint}</div> : null}
    </>
  );
  if (href) {
    return (
      <Link href={href} className="card card-hover card-pad block">
        {body}
      </Link>
    );
  }
  return <div className="card card-hover card-pad">{body}</div>;
}
