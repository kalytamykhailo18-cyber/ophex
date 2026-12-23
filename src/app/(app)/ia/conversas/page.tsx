import Link from "next/link";
import { and, gte, desc } from "drizzle-orm";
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
  type ConvRow,
} from "@/lib/ai-conversations";
import PageHeader from "@/components/PageHeader";
import { IconChart } from "@/components/icons";

export const metadata = { title: "Conversas de IA" };

function startOfMonth(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
}
const fmtWhen = (d: Date) => new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

export default async function ConversasPage({
  searchParams,
}: {
  searchParams: Promise<{ outcome?: string; channel?: string; flagged?: string; pg?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { outcome: outcomeP, channel: channelP, flagged: flaggedP, pg: pgP } = await searchParams;

  const periodStart = startOfMonth();
  const all = await db
    .select()
    .from(aiConversations)
    .where(and(tenantFilter(user, aiConversations.companyId, aiConversations.clinicId), gte(aiConversations.startedAt, periodStart)))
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
    const merged = { outcome: outcomeF, channel: channelF, flagged: onlyFlagged ? "1" : undefined, ...patch };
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

  const periodLabel = periodStart.toLocaleDateString("pt-BR", { day: "2-digit", month: "long" });

  return (
    <div>
      <PageHeader
        backHref="/ia"
        backLabel="Inteligência"
        title="Conversas de IA"
        subtitle={`O que a IA atendeu em produção este mês, desde ${periodLabel} — com o desfecho de cada conversa e onde ela precisa melhorar.`}
      >
        <Link href="/ia" className="btn btn-outline">Visão geral</Link>
        <Link href="/ia/conversas/export" className="btn btn-outline" prefetch={false}>Exportar CSV</Link>
      </PageHeader>

      {all.length === 0 ? (
        <div className="card p-8 text-center">
          <IconChart className="mx-auto mb-3 h-8 w-8 opacity-40" />
          <p className="font-medium">Ainda não há conversas atendidas por IA neste mês.</p>
          <p className="mt-1 text-sm opacity-70">
            Quando os agentes começarem a atender, cada conversa aparece aqui com seu desfecho, o transcrito anotado e o
            que ajustar.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Visão agregada */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="card p-4">
              <p className="text-sm opacity-70">Conversas no mês</p>
              <p className="mt-1 text-2xl font-semibold">{all.length}</p>
            </div>
            <div className="card p-4">
              <p className="text-sm opacity-70">Taxa de handoff</p>
              <p className="mt-1 text-2xl font-semibold">{handoff}%</p>
              <p className="mt-1 text-xs opacity-60">Passadas para um atendente humano.</p>
            </div>
            <div className="card p-4">
              <p className="text-sm opacity-70">Erros e abandonos</p>
              <p className="mt-1 text-2xl font-semibold">{errors}%</p>
              <p className="mt-1 text-xs opacity-60">Sinaliza agente mal configurado ou abusado.</p>
            </div>
          </div>

          <div className="card p-5">
            <h2 className="font-medium">Desfechos no mês</h2>
            <ul className="mt-3 space-y-2">
              {counts.map((c) => (
                <li key={c.outcome}>
                  <div className="flex items-center justify-between text-sm">
                    <span>{c.label}</span>
                    <span className="opacity-70">{c.count} · {c.pct}%</span>
                  </div>
                  <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-black/10">
                    <div className="h-full rounded-full bg-indigo-500" style={{ width: `${c.pct}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="card p-5">
              <h2 className="font-medium">Principais motivos de handoff</h2>
              {reasons.length === 0 ? (
                <p className="mt-2 text-sm opacity-60">Nenhum handoff com motivo registrado no período.</p>
              ) : (
                <ul className="mt-3 space-y-1.5 text-sm">
                  {reasons.map((r) => (
                    <li key={r.label} className="flex items-center justify-between gap-3">
                      <span>{r.label}</span>
                      <span className="shrink-0 opacity-70">{r.count}×</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card p-5">
              <h2 className="font-medium">Perguntas sem resposta</h2>
              <p className="mt-1 text-xs opacity-60">Lista de to-do da base de conhecimento. Abra a conversa para virar uma entrada.</p>
              {unanswered.length === 0 ? (
                <p className="mt-2 text-sm opacity-60">Nenhuma pergunta pendente de conhecimento.</p>
              ) : (
                <ul className="mt-3 space-y-1.5 text-sm">
                  {unanswered.map((r) => (
                    <li key={r.label} className="flex items-center justify-between gap-3">
                      <span>{r.label}</span>
                      <span className="shrink-0 opacity-70">{r.count}×</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          {/* Filtros */}
          <div className="flex flex-wrap items-center gap-2">
            <Link href={qs({ outcome: undefined })} aria-current={!outcomeF || undefined} className={`btn btn-sm ${!outcomeF ? "btn-primary" : "btn-ghost"}`}>Todos os desfechos</Link>
            {OUTCOME_ORDER.map((o) => (
              <Link key={o} href={qs({ outcome: outcomeF === o ? undefined : o })} aria-current={outcomeF === o || undefined} className={`btn btn-sm ${outcomeF === o ? "btn-primary" : "btn-ghost"}`}>
                {outcomeLabel[o]}
              </Link>
            ))}
            <span className="mx-1 opacity-30">|</span>
            {(["whatsapp", "instagram", "email"] as const).map((ch) => (
              <Link key={ch} href={qs({ channel: channelF === ch ? undefined : ch })} aria-current={channelF === ch || undefined} className={`btn btn-sm ${channelF === ch ? "btn-primary" : "btn-ghost"}`}>
                {usageChannelLabel[ch]}
              </Link>
            ))}
            <Link href={qs({ flagged: onlyFlagged ? undefined : "1" })} aria-current={onlyFlagged || undefined} className={`btn btn-sm ${onlyFlagged ? "btn-primary" : "btn-ghost"}`}>
              Só sinalizadas
            </Link>
          </div>

          {/* Lista */}
          {list.length > 0 ? (
            <div className="mb-2 flex items-center justify-end">
              <span className="text-xs opacity-60" data-conversas-range>{rangeFrom}–{rangeTo} de {list.length}</span>
            </div>
          ) : null}
          <div className="card divide-y divide-black/5" data-conversas-list>
            {list.length === 0 ? (
              <p className="p-6 text-center text-sm opacity-60">Nenhuma conversa com esses filtros.</p>
            ) : (
              pageList.map((c) => (
                <Link key={c.id} href={`/ia/conversas/${c.id}`} className="flex items-center gap-3 p-4 transition hover:bg-black/[0.02]">
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium">
                      {c.contactName}
                      {c.flagged && <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-800">Sinalizada</span>}
                    </p>
                    <p className="mt-0.5 text-xs opacity-60">
                      {c.agentName} · {usageChannelLabel[c.channel]} · {fmtWhen(c.startedAt)} · {c.messageCount} msgs
                    </p>
                  </div>
                  {c.hadGuardrail && <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">guardrail</span>}
                  {c.hadError && <span className="shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-800">erro</span>}
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${outcomeBadge[c.outcome]}`}>{outcomeLabel[c.outcome]}</span>
                </Link>
              ))
            )}
          </div>
          {pageCount > 1 ? (
            <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Paginação de conversas" data-conversas-pagination>
              {page > 1 ? (
                <Link href={qs({ pg: page - 1 === 1 ? undefined : String(page - 1) })} className="btn btn-sm btn-outline" data-page-prev>Anteriores<LinkPending /></Link>
              ) : <span />}
              <span className="text-xs opacity-60">Página {page} de {pageCount}</span>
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
