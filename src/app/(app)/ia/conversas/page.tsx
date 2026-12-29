import Link from "next/link";
import { and, gte, lt, desc } from "drizzle-orm";
import { db } from "@/db";
import { aiConversations } from "@/db/schema";
import LinkPending from "@/components/ui/LinkPending";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import {
  outcomeLabel,
  outcomeBadge,
  usageChannelLabel,
  outcomeCounts,
  handoffRate,
  errorRate,
  topHandoffReasons,
  topUnansweredQuestions,
  isOutcome,
  isChannel,
  OUTCOME_ORDER,
  CONV_PERIODS,
  CONV_PERIOD_LABEL,
  isConvPeriod,
  convPeriodRange,
  type ConvPeriod,
  type ConvRow,
} from "@/lib/ai-conversations";
import PageHeader from "@/components/PageHeader";
import { IconChart, IconChevron } from "@/components/icons";

export const metadata = { title: "Conversas de IA" };

// Instante REAL (início da conversa) no fuso da clínica (Brasília), não no do
// servidor (UTC): sem timeZone sairia ~3h adiantado.
const fmtWhen = (d: Date) => new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

export default async function ConversasPage({
  searchParams,
}: {
  searchParams: Promise<{ outcome?: string; channel?: string; flagged?: string; pg?: string; period?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { outcome: outcomeP, channel: channelP, flagged: flaggedP, pg: pgP, period: periodP } = await searchParams;

  const period: ConvPeriod = isConvPeriod(periodP) ? periodP : "month";
  const { start: periodStart, end: periodEnd } = convPeriodRange(period);
  const all = await db
    .select()
    .from(aiConversations)
    .where(
      and(
        tenantFilter(user, aiConversations.companyId, aiConversations.clinicId),
        gte(aiConversations.startedAt, periodStart),
        periodEnd ? lt(aiConversations.startedAt, periodEnd) : undefined,
      ),
    )
    .orderBy(desc(aiConversations.startedAt));

  const aggRows: ConvRow[] = all.map((c) => ({
    id: c.id,
    outcome: c.outcome,
    channel: c.channel,
    agentName: c.agentName,
    handoffReason: c.handoffReason,
    unansweredQuestion: c.unansweredQuestion,
    flagged: c.flagged,
    resolvedToKnowledge: c.resolvedToKnowledge,
  }));

  const counts = outcomeCounts(aggRows);
  const handoff = handoffRate(aggRows);
  const errors = errorRate(aggRows);
  const reasons = topHandoffReasons(aggRows);
  const unanswered = topUnansweredQuestions(aggRows);

  // Filtros da lista (aggregate continua sobre o período inteiro).
  const outcomeF = isOutcome(outcomeP) ? outcomeP : undefined;
  const channelF = isChannel(channelP) ? channelP : undefined;
  const onlyFlagged = flaggedP === "1";
  const list = all.filter(
    (c) =>
      (!outcomeF || c.outcome === outcomeF) &&
      (!channelF || c.channel === channelF) &&
      (!onlyFlagged || c.flagged),
  );

  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged = {
      outcome: outcomeF,
      channel: channelF,
      flagged: onlyFlagged ? "1" : undefined,
      period: period === "month" ? undefined : (period as string),
      ...patch,
    };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/ia/conversas?${s}` : "/ia/conversas";
  };

  const PAGE_SIZE = 50;
  const pageCount = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(pgP) || 1), pageCount);
  const pageList = list.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const rangeFrom = list.length === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeTo = Math.min(page * PAGE_SIZE, list.length);

  const fmtDay = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "long" });
  const rangeLabel =
    period === "prev" && periodEnd
      ? `de ${fmtDay(periodStart)} a ${fmtDay(new Date(periodEnd.getTime() - 1))}`
      : period === "7d"
        ? `desde ${fmtDay(periodStart)}`
        : `desde ${fmtDay(periodStart)}`;
  // Rótulos dos agregados acompanham o período escolhido: com o seletor
  // de período a lista deixou de ficar presa ao mês, então "no mês" fixo
  // contradiz o número mostrado (ex.: 7 dias). Frase natural por período.
  const periodPhrase = period === "prev" ? "no mês passado" : period === "7d" ? "nos últimos 7 dias" : "no mês";

  return (
    <div className="stagger">
      <PageHeader
        backHref="/ia"
        backLabel="Inteligência"
        title="Conversas de IA"
        subtitle={`O que a IA atendeu em produção — ${CONV_PERIOD_LABEL[period].toLowerCase()}, ${rangeLabel} — com o desfecho de cada conversa e onde ela precisa melhorar.`}
      >
        <Link href="/ia" className="btn btn-outline">Visão geral</Link>
        <Link href={`/ia/conversas/export${period === "month" ? "" : `?period=${period}`}`} className="btn btn-outline" prefetch={false}>Exportar CSV</Link>
      </PageHeader>

      {/* Seletor de período: a lista e os agregados não ficam mais presos ao mês
          corrente — dá para revisar o mês anterior ou os últimos 7 dias. Trocar
          o período volta para a página 1 (pg sai no qs). */}
      <div className="mb-5 flex flex-wrap items-center gap-2" data-period-filter>
        {CONV_PERIODS.map((p) => (
          <Link
            key={p}
            href={qs({ period: p === "month" ? undefined : p, pg: undefined })}
            aria-current={period === p || undefined}
            data-period={p}
            className="chip"
          >
            {CONV_PERIOD_LABEL[p]}
          </Link>
        ))}
      </div>

      {all.length === 0 ? (
        <div className="card p-8 text-center">
          <IconChart className="mx-auto mb-3 h-8 w-8 text-faint" />
          <p className="font-medium">Ainda não há conversas atendidas por IA neste período ({CONV_PERIOD_LABEL[period].toLowerCase()}).</p>
          <p className="mt-1 text-sm text-muted">
            Quando os agentes começarem a atender, cada conversa aparece aqui com seu desfecho, o transcrito anotado e o
            que ajustar.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Visão agregada */}
          <div className="stagger-cards grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="card p-4">
              <p className="text-sm text-muted" data-agg-count-label>Conversas {periodPhrase}</p>
              <p className="mt-1 text-2xl font-semibold">{all.length}</p>
            </div>
            <div className="card p-4">
              <p className="text-sm text-muted">Taxa de handoff</p>
              <p className="mt-1 text-2xl font-semibold">{handoff}%</p>
              <p className="mt-1 text-xs text-faint">Passadas para um atendente humano.</p>
            </div>
            <div className="card p-4">
              <p className="text-sm text-muted">Erros e abandonos</p>
              <p className="mt-1 text-2xl font-semibold">{errors}%</p>
              <p className="mt-1 text-xs text-faint">Sinaliza agente mal configurado ou abusado.</p>
            </div>
          </div>

          <div className="card p-5">
            <h2 className="font-medium" data-agg-outcomes-label>Desfechos {periodPhrase}</h2>
            <ul className="stagger-cards mt-3 space-y-2">
              {counts.map((c) => (
                <li key={c.outcome}>
                  <div className="flex items-center justify-between text-sm">
                    <span>{c.label}</span>
                    <span className="text-muted">{c.count} · {c.pct}%</span>
                  </div>
                  <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-2">
                    <div
                      className="bar-grow h-full rounded-full"
                      style={{ width: `${c.count > 0 ? Math.max(2, c.pct) : 0}%`, backgroundImage: "var(--grad-brand)" }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="card p-5">
              <h2 className="font-medium">Principais motivos de handoff</h2>
              {reasons.length === 0 ? (
                <p className="mt-2 text-sm text-faint">Nenhum handoff com motivo registrado no período.</p>
              ) : (
                <ul className="mt-3 space-y-1.5 text-sm">
                  {reasons.map((r) => (
                    <li key={r.label} className="flex items-center justify-between gap-3">
                      <span>{r.label}</span>
                      <span className="shrink-0 text-muted">{r.count}×</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card p-5">
              <h2 className="font-medium">Perguntas sem resposta</h2>
              <p className="mt-1 text-xs text-faint">Lista de to-do da base de conhecimento. Abra a conversa para virar uma entrada.</p>
              {unanswered.length === 0 ? (
                <p className="mt-2 text-sm text-faint">Nenhuma pergunta pendente de conhecimento.</p>
              ) : (
                <ul className="mt-3 space-y-1.5 text-sm">
                  {unanswered.map((r) => (
                    <li key={r.label} className="flex items-center justify-between gap-3">
                      <span>{r.label}</span>
                      <span className="shrink-0 text-muted">{r.count}×</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Filtros */}
          <div className="flex flex-wrap items-center gap-2">
            <Link href={qs({ outcome: undefined })} aria-current={!outcomeF || undefined} className="chip">Todos os desfechos</Link>
            {OUTCOME_ORDER.map((o) => (
              <Link key={o} href={qs({ outcome: outcomeF === o ? undefined : o })} aria-current={outcomeF === o || undefined} className="chip">
                {outcomeLabel[o]}
              </Link>
            ))}
            <span className="mx-1 h-5 w-px bg-line-strong" aria-hidden="true" />
            {(["whatsapp", "instagram", "email"] as const).map((ch) => (
              <Link key={ch} href={qs({ channel: channelF === ch ? undefined : ch })} aria-current={channelF === ch || undefined} className="chip">
                {usageChannelLabel[ch]}
              </Link>
            ))}
            <Link href={qs({ flagged: onlyFlagged ? undefined : "1" })} aria-current={onlyFlagged || undefined} className="chip">
              Só sinalizadas
            </Link>
          </div>

          {/* Lista */}
          {list.length > 0 ? (
            <div className="mb-2 flex items-center justify-end">
              <span className="text-xs text-faint" data-conversas-range>{rangeFrom}–{rangeTo} de {list.length}</span>
            </div>
          ) : null}
          <div className="stagger-cards card divide-y divide-line" data-conversas-list>
            {list.length === 0 ? (
              <div className="p-6 text-center">
                <p className="text-sm text-faint">Nenhuma conversa com esses filtros.</p>
                {(outcomeF || channelF || onlyFlagged) ? (
                  <Link href={qs({ outcome: undefined, channel: undefined, flagged: undefined })} className="btn btn-sm btn-outline mt-3" data-clear-filters>Limpar filtros</Link>
                ) : null}
              </div>
            ) : (
              pageList.map((c) => (
                <Link
                  key={c.id}
                  href={`/ia/conversas/${c.id}`}
                  className="group flex items-center gap-3 p-4 transition-colors hover:bg-brand-50 focus-visible:bg-brand-50 focus-visible:outline-none"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate link group-hover:decoration-brand">
                      {c.contactName}
                      {c.flagged && <span className="badge badge-danger ml-2 align-middle">Sinalizada</span>}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {c.agentName} · {usageChannelLabel[c.channel]} · {fmtWhen(c.startedAt)} · {c.messageCount} msgs
                    </p>
                  </div>
                  {c.hadGuardrail && <span className="badge badge-warn shrink-0">guardrail</span>}
                  {c.hadError && <span className="badge badge-danger shrink-0">erro</span>}
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${outcomeBadge[c.outcome]}`}>{outcomeLabel[c.outcome]}</span>
                  <IconChevron className="h-4 w-4 shrink-0 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
                </Link>
              ))
            )}
          </div>
          {pageCount > 1 ? (
            <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Paginação de conversas" data-conversas-pagination>
              {page > 1 ? (
                <Link href={qs({ pg: page - 1 === 1 ? undefined : String(page - 1) })} className="btn btn-sm btn-outline" data-page-prev>Anteriores<LinkPending /></Link>
              ) : <span />}
              <span className="text-xs text-faint">Página {page} de {pageCount}</span>
              {page < pageCount ? (
                <Link href={qs({ pg: String(page + 1) })} className="btn btn-sm btn-outline" data-page-next>Próximas<LinkPending /></Link>
              ) : <span />}
            </nav>
          ) : null}
        </div>
      )}
    </div>
  );
}
