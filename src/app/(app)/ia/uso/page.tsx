import Link from "next/link";
import { and, eq, gte, desc } from "drizzle-orm";
import { db } from "@/db";
import { aiUsageEvents, subscriptions } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { PLANS, type PlanId } from "@/lib/billing";
import {
  totalsOf,
  byAgent,
  byTier,
  limitState,
  formatBRL,
  usageChannelLabel,
  DEGRADATION_NOTE,
  type UsageRow,
} from "@/lib/ai-cost";
import { setAiAlertThreshold } from "@/lib/actions/ai-usage";
import { saoPauloMonthStart } from "@/lib/tz";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ToastForm from "@/components/ui/ToastForm";
import { IconChart, IconSparkles } from "@/components/icons";

export const metadata = { title: "Uso e custo de IA" };

export default async function UsoPage() {
  const user = await requireUser();
  await requireCap(user, "ai.view");

  // Mês no fuso da clínica (Brasília), igual à cota enforçada no runtime
  // (ai/runtime.ts) — enforcement e exibição precisam da MESMA fronteira, senão o
  // painel mostraria um total diferente do que o runtime bloqueia perto da virada.
  const periodStart = saoPauloMonthStart();

  const [sub] = await db
    .select({ plan: subscriptions.plan, threshold: subscriptions.aiAlertThreshold })
    .from(subscriptions)
    .where(eq(subscriptions.companyId, user.companyId))
    .limit(1);
  const plan: PlanId = (sub?.plan as PlanId) ?? "profissional";
  const threshold = sub?.threshold ?? 80;
  const planLimit = PLANS[plan].limits.ai;

  const events = await db
    .select({
      agentId: aiUsageEvents.agentId,
      agentName: aiUsageEvents.agentName,
      channel: aiUsageEvents.channel,
      modelTier: aiUsageEvents.modelTier,
      requests: aiUsageEvents.requests,
      costCents: aiUsageEvents.costCents,
    })
    .from(aiUsageEvents)
    .where(and(tenantFilter(user, aiUsageEvents.companyId, aiUsageEvents.clinicId), gte(aiUsageEvents.createdAt, periodStart)))
    .orderBy(desc(aiUsageEvents.createdAt));

  const rows = events as UsageRow[];
  const hasUsage = rows.length > 0;
  const totals = totalsOf(rows);
  const agents = byAgent(rows);
  const tiers = byTier(rows);
  const limit = limitState(totals.requests, planLimit, threshold);

  // Repartição de conversas por canal (texto curto de apoio).
  const channelCounts = rows.reduce<Record<string, number>>((acc, r) => {
    acc[r.channel] = (acc[r.channel] ?? 0) + 1;
    return acc;
  }, {});

  const periodLabel = periodStart.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", timeZone: "America/Sao_Paulo" });
  const barPct = Math.min(100, limit.pct);
  // Quem pode de fato trocar o plano (mesma capability da tela de Assinatura): só a
  // esses mostramos o botão de upgrade, para a afordância não levar a uma página
  // sem permissão (regra no-orphan: a visibilidade da entrada casa com a cap do destino).
  const canUpgrade = hasCap(user.capabilities, "billing.manage");

  return (
    <div className="stagger">
      <PageHeader
        backHref="/ia"
        backLabel="Inteligência"
        title="Uso e custo de IA"
        subtitle={`Quanto a IA está atendendo e custando — este mês, desde ${periodLabel}. Os valores de custo são uma estimativa de operação.`}
      >
        <Link href="/ia" className="btn btn-outline">Visão geral</Link>
        {hasUsage ? <Link href="/ia/uso/export" className="btn btn-outline" prefetch={false}>Exportar CSV</Link> : null}
      </PageHeader>

      <div className="space-y-6">
        {/* Resumo do período (só quando há consumo). */}
        {hasUsage ? (
          <div className="stagger-cards grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="card p-4">
              <p className="text-sm text-muted">Conversas atendidas</p>
              <p className="mt-1 text-2xl font-semibold">{totals.conversations}</p>
              <p className="mt-1 text-xs text-faint">
                {Object.entries(channelCounts)
                  .map(([c, n]) => `${usageChannelLabel[c as keyof typeof usageChannelLabel] ?? c}: ${n}`)
                  .join(" · ")}
              </p>
            </div>
            <div className="card p-4">
              <p className="text-sm text-muted">Requisições ao modelo</p>
              <p className="mt-1 text-2xl font-semibold">{totals.requests}</p>
              <p className="mt-1 text-xs text-faint">É o que conta para o limite de IA do plano.</p>
            </div>
            <div className="card p-4">
              <p className="text-sm text-muted">Custo estimado</p>
              <p className="mt-1 text-2xl font-semibold">{formatBRL(totals.costCents)}</p>
              <p className="mt-1 text-xs text-faint">Estimativa de operação, não o valor da fatura.</p>
            </div>
          </div>
        ) : null}

        {/* Consumo contra o limite do plano + limiar de alerta. Sempre visível
            (mesmo em 0%): o alerta é justamente o que se quer configurar ANTES
            de o consumo começar, e esta tela é o destino do "definir alerta". */}
        <div className="card p-5" data-ai-limit-card>
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-medium">Consumo no plano {PLANS[plan].name}</h2>
            <span className="text-sm text-muted">
              {limit.used} de {limit.limit} ações de IA ({limit.pct}%)
            </span>
          </div>
          <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-surface-2">
            <div
              className={`bar-grow h-full rounded-full ${limit.atLimit ? "bg-danger" : limit.approaching ? "bg-warn" : "bg-success"}`}
              style={{ width: `${barPct}%` }}
            />
          </div>
          <p className="mt-2 text-sm text-muted">
            {limit.atLimit
              ? "Limite de IA do plano atingido neste mês."
              : hasUsage
                ? `Restam ${limit.remaining} ações de IA neste mês.`
                : `Nenhuma ação de IA usada ainda neste mês. Limite do plano: ${limit.limit}.`}
          </p>

          {limit.atLimit && (
            <div className="anim-field mt-3 rounded-lg border border-danger/30 bg-danger-50 p-3 text-sm text-danger">
              <strong>Limite atingido.</strong> {DEGRADATION_NOTE}
              {canUpgrade ? (
                <div className="mt-3">
                  <Link href="/configuracoes/assinatura" className="btn btn-sm btn-primary">
                    Ver planos e aumentar o limite
                  </Link>
                </div>
              ) : (
                <p className="mt-2 text-xs text-danger/80">
                  Para liberar mais IA este mês, peça a quem cuida da assinatura da clínica para avaliar um plano maior.
                </p>
              )}
            </div>
          )}
          {limit.approaching && (
            <div className="anim-field mt-3 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">
              <strong>Consumo próximo do limite.</strong> Já passou de {limit.threshold}% do limite de IA do plano este
              mês. Vale acompanhar ou considerar um plano maior antes do fim do ciclo.
              {canUpgrade ? (
                <div className="mt-3">
                  <Link href="/configuracoes/assinatura" className="btn btn-sm btn-outline">
                    Ver planos
                  </Link>
                </div>
              ) : null}
            </div>
          )}
          {!limit.atLimit && !limit.approaching && (
            <p className="mt-3 text-sm text-faint">{DEGRADATION_NOTE}</p>
          )}

          {/* Limiar de alerta */}
          <ToastForm action={setAiAlertThreshold} className="mt-4 flex flex-wrap items-end gap-3 border-t border-line-strong pt-4" data-ai-alert-form>
            <label className="text-sm">
              <span className="mb-1 block text-muted">Avisar ao atingir</span>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  name="threshold"
                  required
                  min={1}
                  max={100}
                  defaultValue={threshold}
                  className="input input-sm w-24"
                />
                <span className="text-muted">% do limite</span>
              </div>
            </label>
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar alerta</SubmitButton>
          </ToastForm>
        </div>

        {!hasUsage ? (
          <div className="card p-8 text-center">
            <IconChart className="mx-auto mb-3 h-8 w-8 text-faint" />
            <p className="font-medium">Ainda não há atendimentos por IA neste mês.</p>
            <p className="mt-1 text-sm text-muted">
              O detalhamento por agente e por nível de modelo aparece aqui quando o consumo começar. O limite do plano e o
              alerta acima já podem ser configurados agora.
            </p>
          </div>
        ) : (
          <>
            {/* Repartição por nível de modelo (roteamento) */}
            <div className="card p-5">
              <div className="flex items-center gap-2">
                <IconSparkles className="h-4 w-4 text-muted" />
                <h2 className="font-medium">Roteamento por nível de modelo</h2>
              </div>
              <p className="mt-1 text-sm text-muted">
                Respostas simples usam o nível econômico; só o que precisa sobe para níveis mais caros. É o principal
                controle de custo.
              </p>
              <ul className="stagger-cards mt-4 space-y-3">
                {tiers.map((t) => (
                  <li key={t.tier}>
                    <div className="flex items-center justify-between text-sm">
                      <span className="font-medium">{t.label}</span>
                      <span className="text-muted">
                        {t.requests} req · {t.requestPct}% · {formatBRL(t.costCents)}
                      </span>
                    </div>
                    <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-2">
                      <div className="bar-grow h-full rounded-full" style={{ width: `${t.requests > 0 ? Math.max(2, t.requestPct) : 0}%`, backgroundImage: "var(--grad-brand)" }} />
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            {/* Por agente */}
            <div className="card p-5">
              <h2 className="font-medium">Uso por agente</h2>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-faint">
                      <th className="py-2 pr-3 font-medium">Agente</th>
                      <th className="py-2 pr-3 text-right font-medium">Conversas</th>
                      <th className="py-2 pr-3 text-right font-medium">Requisições</th>
                      <th className="py-2 text-right font-medium">Custo estimado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {agents.map((a) => (
                      <tr key={a.agentId ?? a.agentName} className="border-t border-line">
                        <td className="py-2 pr-3">{a.agentName}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{a.conversations}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{a.requests}</td>
                        <td className="py-2 text-right tabular-nums">{formatBRL(a.costCents)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-line-strong font-medium">
                      <td className="py-2 pr-3">Total</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{totals.conversations}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{totals.requests}</td>
                      <td className="py-2 text-right tabular-nums">{formatBRL(totals.costCents)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
