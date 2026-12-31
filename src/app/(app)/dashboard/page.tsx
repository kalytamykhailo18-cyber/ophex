import Link from "next/link";
import { and, count, eq, gte, isNull, lt, asc, ne, sql, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, payments, tasks, clinics } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { isClinicalRole } from "@/lib/referrals";
import { setAppointmentStatusForm } from "@/lib/actions/appointments";
import {
  apptStatusLabel,
  apptStatusBadge,
} from "@/lib/stages";
import type { ApptStatus } from "@/db/schema";
import { brl } from "@/lib/format";
import { saoPauloCalendarDateUtc } from "@/lib/tz";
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
  // "Consultas de hoje" filtra appointments.startsAt, que é FLUTUANTE (parede da
  // clínica gravada como UTC: SP 09:00 == 09:00Z). Logo o limite do dia tem de ser
  // a meia-noite do dia-calendário de Brasília TAMBÉM no referencial flutuante
  // (= meia-noite UTC dessa data), não o INSTANTE real da meia-noite SP. Antes usava
  // saoPauloDayStart (instante real = SP 00:00 = 03:00Z), que ficava 3h adiantado
  // frente ao startsAt flutuante: perdia as consultas de SP 00:00-02:59 de hoje e
  // mostrava as de 00:00-02:59 de amanhã. saoPauloCalendarDateUtc dá a meia-noite
  // flutuante, o mesmo referencial que a agenda/freeSlots usam (INC511/513). SP não
  // tem horário de verão desde 2019, então +24h é exatamente a virada seguinte.
  const start = saoPauloCalendarDateUtc(d);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}
const SP_TZ = "America/Sao_Paulo";
// Quantos minutos o fuso de Brasília está à frente do UTC no instante dado
// (robusto a mudanças de regra de horário de verão, sem depender do fuso do
// servidor, que aqui roda em UTC).
function spOffsetMinutes(at: Date): number {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: SP_TZ,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const g: Record<string, number> = {};
  for (const part of p) if (part.type !== "literal") g[part.type] = Number(part.value);
  const asUtc = Date.UTC(g.year, g.month - 1, g.day, g.hour === 24 ? 0 : g.hour, g.minute, g.second);
  return (asUtc - at.getTime()) / 60000;
}
// Início do mês corrente no fuso da clínica (Brasília), como instante UTC. Isso
// faz "Receita no mês" usar a MESMA fronteira de mês do relatório financeiro
// (reports-server, ymInSaoPaulo). Antes usava o mês do fuso do servidor (UTC);
// perto da virada do mês os dois números divergiam numa janela de ~3h.
function monthStart(d = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SP_TZ, year: "numeric", month: "2-digit" }).formatToParts(d);
  const y = Number(parts.find((p) => p.type === "year")!.value);
  const m = Number(parts.find((p) => p.type === "month")!.value);
  const utcGuess = Date.UTC(y, m - 1, 1, 0, 0, 0);
  return new Date(utcGuess - spOffsetMinutes(new Date(utcGuess)) * 60000);
}
function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}
// startsAt da consulta é FLUTUANTE (parede da clínica gravada como UTC): renderiza
// em UTC para mostrar a hora de parede SP crua, robusto ao fuso do servidor (mesma
// convenção da agenda/lembretes; sem isto só acerta porque o processo roda em UTC).
const hhmm = (d: Date) => d.toLocaleTimeString("pt-BR", { timeZone: "UTC", hour: "2-digit", minute: "2-digit" });

export const metadata = { title: "Início" };

export default async function DashboardPage() {
  const user = await requireUser();
  await requireCap(user, "dashboard.view");
  const now = new Date();
  // "Agora" em valor FLUTUANTE, para comparar com startsAt flutuante (parede SP
  // gravada como UTC). Sem isto, (startsAt >= now) mistura flutuante com instante
  // real e erra ~3h: às 08h SP uma consulta das 09h SP (futura) era vista como
  // passada e não virava a "próxima". (= now - 3h p/ SP; mesma convenção INC399/400.)
  const nowFloat = new Date(now.getTime() + spOffsetMinutes(now) * 60000);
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
        clinicId: appointments.clinicId,
        clinicName: clinics.name,
      })
      .from(appointments)
      .innerJoin(patients, eq(appointments.patientId, patients.id))
      .leftJoin(clinics, eq(appointments.clinicId, clinics.id))
      .where(
        and(
          tenantFilter(user, appointments.companyId, appointments.clinicId),
          gte(appointments.startsAt, start),
          lt(appointments.startsAt, end),
        ),
      )
      .orderBy(asc(appointments.startsAt)),
    // Stat "Pacientes" leva à lista /pacientes, que oculta arquivados (mas mostra
    // anonimizados, p/ acesso ao registro retido — INC 1665). O número precisa bater
    // com a lista: exclui arquivado, mantém anonimizado. Antes contava os arquivados
    // (ocultos ao clicar), inflando o KPI.
    db.select({ n: count() }).from(patients).where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt))),
    // "Aguardando confirmação": só pedidos AINDA confirmáveis — de hoje em diante.
    // Sem o corte por data, consultas "scheduled" antigas (não há varredura que as
    // marque no_show automaticamente) ficavam acumuladas para sempre: o número nunca
    // zerava ("em dia") e inflava com pedidos passados que já não dá para confirmar.
    // `start` é a meia-noite flutuante de hoje em SP (mesmo referencial do startsAt).
    db
      .select({ n: count() })
      .from(appointments)
      .where(and(tenantFilter(user, appointments.companyId, appointments.clinicId), eq(appointments.status, "scheduled"), gte(appointments.startsAt, start))),
    db
      .select({ stage: patients.stage, n: count() })
      .from(patients)
      // Funil do painel: espelha o board (/funil) e o relatório de conversão — conta só
      // contato ativo. Arquivado e anonimizado (LGPD) saem, senão a distribuição por
      // etapa do dashboard não bate com a da página de funil (INC 1664/1665).
      .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt), ne(patients.lgpdStatus, "anonymized")))
      .groupBy(patients.stage),
    // "Receita no mês" = dinheiro RECEBIDO no mês (regime de caixa), igual ao
    // relatório financeiro/MRR (reports-server §6.5): soma do recebido líquido de
    // estorno, datada por paidAt (quando entrou), não por createdAt (quando a
    // cobrança foi criada). Sem isso, uma cobrança criada no mês passado e paga
    // neste sumia da receita, e pagamentos parciais/estornos não batiam com o
    // relatório. paidAt só é preenchido quando o pagamento é de fato recebido.
    db
      .select({ total: sql<number>`coalesce(sum(${payments.amountPaidCents} - ${payments.amountRefundedCents}), 0)::int` })
      .from(payments)
      .where(
        and(
          tenantFilter(user, payments.companyId, payments.clinicId),
          gte(payments.paidAt, monthStart()),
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
    todayList.find((a) => (a.endsAt ?? a.startsAt) >= nowFloat && a.status !== "canceled" && a.status !== "no_show")?.id ?? null;
  // Para quem vê mais de uma unidade (ex.: dono com clinicId nulo), marca a
  // unidade de cada consulta — sem isso, a agenda do dia mistura unidades sem
  // dizer qual é qual. Só aparece quando o dia realmente tem mais de uma.
  const multiUnit = new Set(todayList.map((a) => a.clinicId ?? "")).size > 1;

  // Nudge de alertas clínicos (spec 8.7 / 4.2): só para o time clínico (mesma
  // regra única do prontuário/alertas — isClinicalRole, sem duplicar o conjunto).
  const isClinical = isClinicalRole(user.role);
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
        return <TodayAgenda todayList={todayList} nextId={nextId} multiUnit={multiUnit} />;
      case "funnel":
        return <FunnelTile stages={funnelStages.map((s) => ({ key: s.key, label: s.label, dot: colorDot(s.color) }))} countOf={stageCountByKey} maxStage={maxStage} />;
      default:
        return null;
    }
  };

  return (
    <div>
      <PageHeader Icon={IconGrid} iconColor="#4f46e5" title={`Olá, ${user.name.split(" ")[0]}`} subtitle="Resumo do dia e do funil da clínica.">
        <Link href="/dashboard/personalizar" className="btn btn-sm btn-outline">
          <IconGrid className="h-4 w-4" /> Personalizar
        </Link>
        <Link href="/agenda" className="btn btn-sm btn-primary">
          <IconPlus className="h-4 w-4" /> Nova consulta
        </Link>
      </PageHeader>

      <PlatformUpdates companyId={user.companyId} role={user.role} />

      {tiles.length === 0 ? (
        <div className="card p-6 text-sm text-muted">
          Seu painel está vazio. <Link href="/dashboard/personalizar" className="link">Escolha os blocos</Link> que quer ver aqui.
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

function TodayAgenda({ todayList, nextId, multiUnit }: { todayList: { id: string; startsAt: Date; endsAt: Date | null; status: ApptStatus; reason: string | null; patientId: string; patientName: string; clinicId: string | null; clinicName: string | null }[]; nextId: string | null; multiUnit: boolean }) {
  return (
    <div className="card">
      <div className="flex items-center justify-between border-b border-line px-5 py-4">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-ink">
          Agenda de hoje
          {todayList.length ? <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold text-muted">{todayList.length}</span> : null}
        </h2>
        <Link href="/agenda" className="group inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 focus-visible:ring-offset-surface">
          Ver agenda <IconChevron className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" />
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
                <Link href={`/pacientes/${a.patientId}`} aria-label={`Abrir ficha de ${a.patientName}`} className="flex min-w-0 flex-1 items-center gap-3 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                  <div className="flex w-12 shrink-0 flex-col items-center">
                    <span className="text-sm font-bold leading-tight text-ink">{hhmm(a.startsAt)}</span>
                    {a.endsAt ? <span className="text-[11px] leading-tight text-faint">{hhmm(a.endsAt)}</span> : null}
                  </div>
                  <span className="avatar shrink-0">{initials(a.patientName)}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-brand underline decoration-brand/25 decoration-1 underline-offset-2 transition-colors group-hover:decoration-brand" title={a.patientName}>{a.patientName}</span>
                      {isNext ? <span className="shrink-0 rounded-full bg-brand px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">Agora</span> : null}
                    </div>
                    <div className="flex items-center gap-1.5 truncate text-xs text-muted">
                      {multiUnit && a.clinicName ? (
                        <span className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-faint" data-unit-chip>{a.clinicName}</span>
                      ) : null}
                      <span className="truncate" title={a.reason?.trim() || "Consulta"}>{a.reason?.trim() || "Consulta"}</span>
                    </div>
                  </div>
                </Link>
                <div className="flex shrink-0 items-center gap-2">
                  <QuickAction status={a.status} id={a.id} />
                  <span className={`badge ${apptStatusBadge[a.status]} inline-flex`} title={apptStatusLabel[a.status]}><span className="dot" /> <span className="hidden sm:inline">{apptStatusLabel[a.status]}</span></span>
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
        <Link href="/funil" className="group inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-brand transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 focus-visible:ring-offset-surface">Abrir <IconChevron className="h-3.5 w-3.5 transition-transform duration-150 group-hover:translate-x-0.5" /></Link>
      </div>
      <ul className="space-y-3.5 p-5">
        {stages.map((s) => {
          const n = countOf(s.key);
          const pct = Math.round((n / maxStage) * 100);
          return (
            <li key={s.key}>
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="font-medium text-ink">{s.label}</span>
                <span className="font-semibold text-muted">{n}</span>
              </div>
              <div className="h-2 w-full overflow-hidden rounded-full bg-brand-50">
                <div className={`bar-grow h-2 rounded-full ${s.dot}`} style={{ width: `${Math.max(pct, n > 0 ? 8 : 0)}%` }} />
              </div>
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
    <Link
      href="/alertas"
      className={`group flex items-center justify-between gap-3 rounded-xl border px-4 py-3 shadow-[var(--shadow-card)] transition-all duration-200 ease-out hover:-translate-y-0.5 hover:shadow-[var(--shadow-lift)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas active:translate-y-0 ${critical > 0 ? "border-danger/30 bg-danger-50 focus-visible:ring-danger" : "border-warn/30 bg-warn-50 focus-visible:ring-warn"}`}
    >
      <span className="flex items-center gap-2 text-sm">
        <IconActivity className={`h-5 w-5 transition-transform duration-200 group-hover:scale-110 ${critical > 0 ? "text-danger" : "text-warn"}`} />
        <span className={`font-semibold ${critical > 0 ? "text-danger" : "text-warn"}`}>
          {count} {count === 1 ? "alerta clínico precisa" : "alertas clínicos precisam"} de ação
          {critical > 0 ? ` · ${critical} crítico${critical > 1 ? "s" : ""}` : ""}
        </span>
      </span>
      <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-brand">
        Ver alertas <span aria-hidden className="transition-transform duration-150 group-hover:translate-x-0.5">→</span>
      </span>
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
    <form action={setAppointmentStatusForm}>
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
  const body = (interactive: boolean) => (
    <>
      <div className="flex items-start justify-between">
        <span className={`flex h-10 w-10 items-center justify-center rounded-xl transition-transform duration-200 ease-out ${toneMap[tone]} ${interactive ? "group-hover:scale-105" : ""}`}>
          <Icon className="h-5 w-5" />
        </span>
        {interactive ? (
          <span className="flex h-7 w-7 items-center justify-center rounded-full border border-line bg-surface-2 text-muted transition-all duration-200 ease-out group-hover:translate-x-0.5 group-hover:border-brand group-hover:bg-brand-50 group-hover:text-brand group-focus-visible:border-brand group-focus-visible:text-brand">
            <IconChevron className="h-4 w-4" />
          </span>
        ) : null}
      </div>
      <div className="mt-3 font-display text-2xl font-bold leading-none tracking-tight text-ink sm:text-[28px]">{value}</div>
      <div className="mt-1.5 text-sm font-medium text-muted">{label}</div>
      {hint ? <div className="mt-0.5 text-xs text-faint">{hint}</div> : null}
    </>
  );
  if (href) {
    return (
      <Link href={href} className="group card card-hover card-pad block">
        {body(true)}
      </Link>
    );
  }
  return <div className="card card-pad">{body(false)}</div>;
}
