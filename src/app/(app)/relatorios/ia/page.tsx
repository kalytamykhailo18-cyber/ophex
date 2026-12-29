import Link from "next/link";
import FilterLink from "@/components/relatorios/FilterLink";
import { and, eq, gte, lte } from "drizzle-orm";
import { db } from "@/db";
import { aiConversations, aiUsageEvents, clinics as clinicsTable } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { recordRecent } from "@/lib/reports-server";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import {
  outcomeCounts,
  handoffRate,
  topHandoffReasons,
  topUnansweredQuestions,
  usageChannelLabel,
  outcomeBadge,
  outcomeLabel,
  type ConvRow,
} from "@/lib/ai-conversations";
import { formatBRL } from "@/lib/ai-cost";
import type { AiUsageChannel } from "@/db/schema";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Desempenho da IA" };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
const CHANNELS: AiUsageChannel[] = ["whatsapp", "instagram", "email"];

type SP = { range?: string; clinic?: string; channel?: string; agent?: string };

export default async function IaReportPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  await recordRecent(user, "ia-desempenho");
  const { range: rangeP, clinic: clinicP, channel: channelP, agent: agentP } = await searchParams;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, end, partial } = rangeToDates(range);
  const channelF = CHANNELS.includes(channelP as AiUsageChannel) ? (channelP as AiUsageChannel) : null;
  const agentF = agentP || null;

  const clinicFilter = user.clinicId ? null : clinicP || null;
  const convConds = [tenantFilter(user, aiConversations.companyId, aiConversations.clinicId)];
  const usageConds = [tenantFilter(user, aiUsageEvents.companyId, aiUsageEvents.clinicId)];
  if (clinicFilter) { convConds.push(eq(aiConversations.clinicId, clinicFilter)); usageConds.push(eq(aiUsageEvents.clinicId, clinicFilter)); }
  if (channelF) { convConds.push(eq(aiConversations.channel, channelF)); usageConds.push(eq(aiUsageEvents.channel, channelF)); }
  if (start) { convConds.push(gte(aiConversations.startedAt, start)); usageConds.push(gte(aiUsageEvents.createdAt, start)); }
  convConds.push(lte(aiConversations.startedAt, end));
  usageConds.push(lte(aiUsageEvents.createdAt, end));

  const convAll = await db
    .select({
      id: aiConversations.id,
      outcome: aiConversations.outcome,
      channel: aiConversations.channel,
      agentName: aiConversations.agentName,
      handoffReason: aiConversations.handoffReason,
      unansweredQuestion: aiConversations.unansweredQuestion,
      flagged: aiConversations.flagged,
      resolvedToKnowledge: aiConversations.resolvedToKnowledge,
    })
    .from(aiConversations)
    .where(and(...convConds));
  const usageAll = await db
    .select({ agentName: aiUsageEvents.agentName, costCents: aiUsageEvents.costCents, requests: aiUsageEvents.requests })
    .from(aiUsageEvents)
    .where(and(...usageConds));

  // Lista de agentes para o filtro (antes de aplicar o filtro de agente).
  const agents = [...new Set(convAll.map((c) => c.agentName))].sort();
  const rows: ConvRow[] = (agentF ? convAll.filter((c) => c.agentName === agentF) : convAll) as ConvRow[];
  const usage = agentF ? usageAll.filter((u) => u.agentName === agentF) : usageAll;

  const total = rows.length;
  const resolvedByAi = rows.filter((r) => r.outcome === "booked" || r.outcome === "paid" || r.outcome === "resolved").length;
  const handed = rows.filter((r) => r.outcome === "handed_off").length;
  const booked = rows.filter((r) => r.outcome === "booked").length;
  const paid = rows.filter((r) => r.outcome === "paid").length;
  const counts = outcomeCounts(rows);
  const handRate = handoffRate(rows);
  const reasons = topHandoffReasons(rows);
  const unanswered = topUnansweredQuestions(rows);
  const costTotal = usage.reduce((s, u) => s + u.costCents, 0);
  const costPerConv = total > 0 ? Math.round(costTotal / total) : 0;
  const costPerBooked = booked > 0 ? Math.round(costTotal / booked) : 0;

  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));

  const qs = (over: Partial<SP>) => {
    const p = new URLSearchParams();
    const m: SP = { range, clinic: clinicFilter ?? undefined, channel: channelF ?? undefined, agent: agentF ?? undefined, ...over };
    if (m.range) p.set("range", m.range);
    if (m.clinic) p.set("clinic", m.clinic);
    if (m.channel) p.set("channel", m.channel);
    if (m.agent) p.set("agent", m.agent);
    const s = p.toString();
    return s ? `/relatorios/ia?${s}` : "/relatorios/ia";
  };
  const convDrill = (outcome: string) => `/ia/conversas?outcome=${outcome}${channelF ? `&channel=${channelF}` : ""}`;

  return (
    <div className="stagger">
      <PageHeader backHref="/relatorios" backLabel="Relatórios" title="Desempenho da IA" subtitle="A IA está valendo o custo: resolução, agendamentos, repasses e custo por resultado.">
        <div className="flex items-center gap-2">
          <a href={`/relatorios/ia/export${exportQs({ range, clinic: clinicFilter, channel: channelF, agent: agentF })}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {/* Período */}
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-faint">Período:</span>
        {["7d", "30d", "90d", "mtd", "ytd", "all"].map((k) => (
          <FilterLink key={k} href={qs({ range: k })} active={range === k}>{rangeLabel(k)}</FilterLink>
        ))}
      </div>
      {/* Canal + agente */}
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-faint">Canal:</span>
        <FilterLink href={qs({ channel: undefined })} active={!channelF}>Todos</FilterLink>
        {CHANNELS.map((c) => <FilterLink key={c} href={qs({ channel: c })} active={channelF === c}>{usageChannelLabel[c]}</FilterLink>)}
        {agents.length > 0 && (
          <>
            <span className="ml-2 text-faint">Agente:</span>
            <FilterLink href={qs({ agent: undefined })} active={!agentF}>Todos</FilterLink>
            {agents.map((a) => <FilterLink key={a} href={qs({ agent: a })} active={agentF === a}>{a}</FilterLink>)}
          </>
        )}
      </div>
      {/* Clínica */}
      {!user.clinicId && clinicList.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-faint">Clínica:</span>
          <FilterLink href={qs({ clinic: undefined })} active={!clinicFilter}>Todas</FilterLink>
          {clinicList.map((c) => <FilterLink key={c.id} href={qs({ clinic: c.id })} active={clinicFilter === c.id}>{c.name}</FilterLink>)}
        </div>
      )}

      <p className="mb-4 text-xs text-faint">
        {rangeLabel(range)} · fuso de Brasília · conversas iniciadas no período; custo reconcilia com Inteligência › Uso.
        {partial && <span className="ml-1 rounded badge badge-warn">período em curso (parcial)</span>}
      </p>

      {/* Destaques */}
      <div className="stagger-cards grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Conversas de IA" value={total} />
        <Stat label="Resolvidas pela IA" value={`${pct(resolvedByAi, total)}%`} />
        <Stat label="Taxa de repasse a humano" value={`${handRate}%`} tone={handRate >= 40 ? "danger" : undefined} />
        <Stat label="Custo por agendamento" value={booked > 0 ? formatBRL(costPerBooked) : "—"} />
      </div>
      <div className="stagger-cards mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Agendamentos pela IA" value={booked} />
        <Stat label="Pagamentos pela IA" value={paid} />
        <Stat label="Custo total" value={formatBRL(costTotal)} />
        <Stat label="Custo por conversa" value={total > 0 ? formatBRL(costPerConv) : "—"} />
      </div>

      {/* Desfechos */}
      <div className="card mt-5 p-5">
        <h2 className="text-sm font-medium">Desfecho das conversas</h2>
        <p className="mt-1 text-xs text-faint">Clique para abrir essas conversas (respeitando as permissões da caixa).</p>
        <ul className="mt-3 space-y-3">
          {counts.map((c) => (
            <li key={c.outcome}>
              <div className="flex items-center justify-between text-sm">
                <Link href={convDrill(c.outcome)} className="inline-flex rounded-full transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 focus-visible:ring-offset-canvas" title="Ver conversas deste desfecho"><span className={`badge ${outcomeBadge[c.outcome]}`}>{outcomeLabel[c.outcome]}</span></Link>
                <span className="tabular-nums"><span className="font-semibold">{c.count}</span><span className="ml-2 text-xs text-faint">{c.pct}%</span></span>
              </div>
              <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-2"><div className="bar-grow h-full rounded-full bg-brand" style={{ width: `${c.count > 0 ? Math.max(4, c.pct) : 0}%` }} /></div>
            </li>
          ))}
        </ul>
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="card p-5">
          <h2 className="text-sm font-medium">Principais motivos de repasse</h2>
          {reasons.length === 0 ? <p className="mt-2 text-xs text-faint">Nenhum repasse no período.</p> : (
            <ul className="mt-2 space-y-1 text-sm">{reasons.map((r) => <li key={r.label} className="flex justify-between"><span>{r.label}</span><span className="tabular-nums text-muted">{r.count}</span></li>)}</ul>
          )}
        </div>
        <div className="card p-5">
          <h2 className="text-sm font-medium">Perguntas sem resposta</h2>
          {unanswered.length === 0 ? <p className="mt-2 text-xs text-faint">Nada pendente de conhecimento.</p> : (
            <ul className="mt-2 space-y-1 text-sm">{unanswered.map((r) => <li key={r.label} className="flex justify-between gap-3"><span className="min-w-0">{r.label}</span><span className="tabular-nums text-muted">{r.count}</span></li>)}</ul>
          )}
        </div>
      </div>

      <Link href="/ia/conversas" className="mt-4 inline-flex items-center gap-1 text-sm link">Ver as conversas <IconArrowRight className="h-4 w-4" /></Link>
      <p className="mt-2 text-xs text-faint">O tempo médio de resposta entra numa próxima evolução (depende do horário de cada turno da conversa).</p>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "danger" }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-faint">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : ""}`}>{value}</p>
    </div>
  );
}
function exportQs(o: { range: string; clinic: string | null; channel: string | null; agent: string | null }): string {
  const p = new URLSearchParams();
  if (o.range) p.set("range", o.range);
  if (o.clinic) p.set("clinic", o.clinic);
  if (o.channel) p.set("channel", o.channel);
  if (o.agent) p.set("agent", o.agent);
  const s = p.toString();
  return s ? `?${s}` : "";
}
