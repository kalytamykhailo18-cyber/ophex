import Link from "next/link";
import { and, eq, gte, desc } from "drizzle-orm";
import { db } from "@/db";
import { aiUsageEvents, subscriptions } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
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
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconChart, IconSparkles } from "@/components/icons";

export const metadata = { title: "Uso e custo de IA" };

function startOfMonth(d = new Date()): Date {
  return new Date(d.getFullYear(), d.getMonth(), 1, 0, 0, 0, 0);
}

export default async function UsoPage() {
  const user = await requireUser();
  await requireCap(user, "ai.view");

  const periodStart = startOfMonth();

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
  const totals = totalsOf(rows);
  const agents = byAgent(rows);
  const tiers = byTier(rows);
  const limit = limitState(totals.requests, planLimit, threshold);

  // Repartição de conversas por canal (texto curto de apoio).
  const channelCounts = rows.reduce<Record<string, number>>((acc, r) => {
    acc[r.channel] = (acc[r.channel] ?? 0) + 1;
    return acc;
  }, {});

  const periodLabel = periodStart.toLocaleDateString("pt-BR", { day: "2-digit", month: "long" });
  const barPct = Math.min(100, limit.pct);

  return (
    <div>
      <PageHeader
        backHref="/ia"
        backLabel="Inteligência"
        title="Uso e custo de IA"
        subtitle={`Quanto a IA está atendendo e custando — este mês, desde ${periodLabel}. Os valores de custo são uma estimativa de operação.`}
      >
        <Link href="/ia" className="btn btn-outline">Visão geral</Link>
        <Link href="/ia/uso/export" className="btn btn-outline" prefetch={false}>Exportar CSV</Link>
      </PageHeader>

      {rows.length === 0 ? (
        <div className="card p-8 text-center">
          <IconChart className="mx-auto mb-3 h-8 w-8 opacity-40" />
          <p className="font-medium">Ainda não há atendimentos por IA neste mês.</p>
          <p className="mt-1 text-sm opacity-70">
            Quando os agentes e o chatbot começarem a atender, o consumo e o custo estimado aparecem aqui, junto com o
            quanto resta do limite do seu plano.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {/* Resumo do período */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div className="card p-4">
              <p className="text-sm opacity-70">Conversas atendidas</p>
              <p className="mt-1 text-2xl font-semibold">{totals.conversations}</p>
              <p className="mt-1 text-xs opacity-60">
                {Object.entries(channelCounts)
                  .map(([c, n]) => `${usageChannelLabel[c as keyof typeof usageChannelLabel] ?? c}: ${n}`)
                  .join(" · ")}
              </p>
            </div>
            <div className="card p-4">
              <p className="text-sm opacity-70">Requisições ao modelo</p>
              <p className="mt-1 text-2xl font-semibold">{totals.requests}</p>
              <p className="mt-1 text-xs opacity-60">É o que conta para o limite de IA do plano.</p>
            </div>
            <div className="card p-4">
              <p className="text-sm opacity-70">Custo estimado</p>
              <p className="mt-1 text-2xl font-semibold">{formatBRL(totals.costCents)}</p>
              <p className="mt-1 text-xs opacity-60">Estimativa de operação, não o valor da fatura.</p>
            </div>
          </div>

          {/* Consumo contra o limite do plano */}
          <div className="card p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-medium">Consumo no plano {PLANS[plan].name}</h2>
              <span className="text-sm opacity-70">
                {limit.used} de {limit.limit} ações de IA ({limit.pct}%)
              </span>
            </div>
            <div className="mt-3 h-3 w-full overflow-hidden rounded-full bg-black/10">
              <div
                className={`h-full rounded-full ${limit.atLimit ? "bg-red-500" : limit.approaching ? "bg-amber-500" : "bg-emerald-500"}`}
                style={{ width: `${barPct}%` }}
              />
            </div>
            <p className="mt-2 text-sm opacity-70">
              {limit.atLimit
                ? "Limite de IA do plano atingido neste mês."
                : `Restam ${limit.remaining} ações de IA neste mês.`}
            </p>

            {limit.atLimit && (
              <div className="mt-3 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">
                <strong>Limite atingido.</strong> {DEGRADATION_NOTE}
              </div>
            )}
            {limit.approaching && (
              <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
                <strong>Consumo próximo do limite.</strong> Já passou de {limit.threshold}% do limite de IA do plano este
                mês. Vale acompanhar ou considerar um plano maior antes do fim do ciclo.
              </div>
            )}
            {!limit.atLimit && !limit.approaching && (
              <p className="mt-3 text-sm opacity-60">{DEGRADATION_NOTE}</p>
            )}

            {/* Limiar de alerta */}
            <form action={setAiAlertThreshold} className="mt-4 flex flex-wrap items-end gap-3 border-t border-black/10 pt-4">
              <label className="text-sm">
                <span className="mb-1 block opacity-70">Avisar ao atingir</span>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    name="threshold"
                    min={1}
                    max={100}
                    defaultValue={threshold}
                    className="input input-sm w-24"
                  />
                  <span className="opacity-70">% do limite</span>
                </div>
              </label>
              <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar alerta</SubmitButton>
            </form>
          </div>

          {/* Repartição por nível de modelo (roteamento) */}
          <div className="card p-5">
            <div className="flex items-center gap-2">
              <IconSparkles className="h-4 w-4 opacity-70" />
              <h2 className="font-medium">Roteamento por nível de modelo</h2>
            </div>
            <p className="mt-1 text-sm opacity-70">
              Respostas simples usam o nível econômico; só o que precisa sobe para níveis mais caros. É o principal
              controle de custo.
            </p>
            <ul className="mt-4 space-y-3">
              {tiers.map((t) => (
                <li key={t.tier}>
                  <div className="flex items-center justify-between text-sm">
                    <span className="font-medium">{t.label}</span>
                    <span className="opacity-70">
                      {t.requests} req · {t.requestPct}% · {formatBRL(t.costCents)}
                    </span>
                  </div>
                  <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-black/10">
                    <div className="h-full rounded-full bg-indigo-500" style={{ width: `${t.requestPct}%` }} />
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
                  <tr className="text-left opacity-60">
                    <th className="py-2 pr-3 font-medium">Agente</th>
                    <th className="py-2 pr-3 text-right font-medium">Conversas</th>
                    <th className="py-2 pr-3 text-right font-medium">Requisições</th>
                    <th className="py-2 text-right font-medium">Custo estimado</th>
                  </tr>
                </thead>
                <tbody>
                  {agents.map((a) => (
                    <tr key={a.agentId ?? a.agentName} className="border-t border-black/5">
                      <td className="py-2 pr-3">{a.agentName}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{a.conversations}</td>
                      <td className="py-2 pr-3 text-right tabular-nums">{a.requests}</td>
                      <td className="py-2 text-right tabular-nums">{formatBRL(a.costCents)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-black/10 font-medium">
                    <td className="py-2 pr-3">Total</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{totals.conversations}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{totals.requests}</td>
                    <td className="py-2 text-right tabular-nums">{formatBRL(totals.costCents)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
