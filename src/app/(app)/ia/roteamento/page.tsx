import Link from "next/link";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { aiRoutingSettings, subscriptions } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { PLANS, type PlanId } from "@/lib/billing";
import { MODEL_TIERS, planAllowsTier } from "@/lib/ai-agents";
import { DEGRADATION_NOTE } from "@/lib/ai-cost";
import {
  PREFERENCES,
  RETRIEVAL_DEPTHS,
  TASK_LABELS,
  DEFAULT_ROUTING,
  clampToPlan,
  estimateProfile,
  type RoutingConfig,
} from "@/lib/ai-routing";
import { applyRoutingPreset, saveAdvancedRouting } from "@/lib/actions/ai-routing";
import PageHeader from "@/components/PageHeader";
import { IconSparkles, IconArrowRight } from "@/components/icons";

export const metadata = { title: "Roteamento e custo de IA" };

export default async function RoteamentoPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  const [sub] = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, user.companyId)).limit(1);
  const plan: PlanId = (sub?.plan as PlanId) ?? "profissional";

  const [row] = await db.select().from(aiRoutingSettings).where(eq(aiRoutingSettings.companyId, user.companyId)).limit(1);
  const stored: RoutingConfig = row
    ? {
        preference: row.preference,
        simpleTier: row.simpleTier,
        replyTier: row.replyTier,
        complexTier: row.complexTier,
        cachingEnabled: row.cachingEnabled,
        retrievalDepth: row.retrievalDepth,
      }
    : { ...DEFAULT_ROUTING };

  // Mostra sempre dentro do plano (mesmo que um downgrade de plano tenha deixado
  // um nível alto gravado de antes).
  const { config, clamped } = clampToPlan(stored, plan);
  const profile = estimateProfile(config);
  const highestAllowed = planAllowsTier(plan, "highest");

  const taskFields: (keyof typeof TASK_LABELS)[] = ["simpleTier", "replyTier", "complexTier"];

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="Roteamento e custo de IA"
        subtitle="Os botões por trás da escolha simples de modelo. Tudo em linguagem de resultado — e nunca acima do que o seu plano permite."
      >
        <Link href="/ia/uso" className="btn btn-outline">Ver uso e custo</Link>
      </PageHeader>

      {clamped.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          Alguns níveis foram ajustados para caber no plano {PLANS[plan].name}: {clamped.join(", ")}. Para liberar o nível
          de melhor qualidade, suba de plano em <Link href="/configuracoes/assinatura" className="underline">Assinatura</Link>.
        </div>
      )}

      {/* Preferência em linguagem de resultado */}
      <div className="card p-5">
        <h2 className="font-medium">Preferência geral</h2>
        <p className="mt-1 text-sm opacity-70">Escolha o que priorizar. Isso ajusta todos os níveis de uma vez.</p>
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          {PREFERENCES.map((p) => {
            const active = config.preference === p.key;
            return (
              <form key={p.key} action={applyRoutingPreset}>
                <input type="hidden" name="preference" value={p.key} />
                <button
                  type="submit"
                  className={`w-full rounded-xl border p-4 text-left transition ${active ? "border-brand-200 bg-brand-50" : "border-black/10 hover:border-brand-100"}`}
                >
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    {p.label}
                    {active && <span className="rounded bg-brand-100 px-1.5 py-0.5 text-xs text-brand">atual</span>}
                  </span>
                  <span className="mt-1 block text-xs opacity-70">{p.hint}</span>
                </button>
              </form>
            );
          })}
        </div>

        <div className="mt-4 flex items-center gap-2 rounded-lg bg-black/[0.03] p-3 text-sm">
          <IconSparkles className="h-4 w-4 opacity-60" />
          <span>
            Efeito estimado de custo: <strong>{profile.level}</strong>. {profile.qualityNote}
          </span>
        </div>
      </div>

      {/* Ajuste fino */}
      <form action={saveAdvancedRouting} className="card mt-5 p-5">
        <h2 className="font-medium">Ajuste fino</h2>
        <p className="mt-1 text-sm opacity-70">Para quem quer os botões. Cada tarefa pode usar um nível diferente.</p>

        <div className="mt-4 space-y-4">
          {taskFields.map((field) => (
            <div key={field} className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium">{TASK_LABELS[field].title}</p>
                <p className="text-xs opacity-60">{TASK_LABELS[field].hint}</p>
              </div>
              <select name={field} defaultValue={config[field]} className="input input-sm w-56">
                {MODEL_TIERS.map((t) => {
                  const locked = !planAllowsTier(plan, t.key);
                  return (
                    <option key={t.key} value={t.key} disabled={locked}>
                      {t.label}{locked ? " (requer plano superior)" : ""}
                    </option>
                  );
                })}
              </select>
            </div>
          ))}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/10 pt-4">
            <div>
              <p className="text-sm font-medium">Recuperação de conhecimento</p>
              <p className="text-xs opacity-60">Quanto da base de conhecimento puxar por resposta.</p>
            </div>
            <select name="retrievalDepth" defaultValue={config.retrievalDepth} className="input input-sm w-56">
              {RETRIEVAL_DEPTHS.map((d) => (
                <option key={d.key} value={d.key}>{d.label}</option>
              ))}
            </select>
          </div>

          <label className="flex items-start gap-3 border-t border-black/10 pt-4">
            <input type="checkbox" name="cachingEnabled" defaultChecked={config.cachingEnabled} className="mt-0.5" />
            <span>
              <span className="block text-sm font-medium">Cache de perguntas repetidas</span>
              <span className="block text-xs opacity-60">Reaproveita respostas de perguntas iguais. Reduz custo sem perder qualidade.</span>
            </span>
          </label>
        </div>

        <div className="mt-5">
          <button type="submit" className="btn btn-sm btn-primary">Salvar ajuste fino</button>
        </div>
      </form>

      {/* Teto do plano */}
      <div className="card mt-5 p-5">
        <h2 className="font-medium">Teto do plano</h2>
        <p className="mt-2 text-sm">
          Seu plano {PLANS[plan].name} inclui <strong>{PLANS[plan].limits.ai}</strong> ações de IA por mês. Nenhuma
          configuração aqui ultrapassa esse teto.
        </p>
        <p className="mt-2 text-sm opacity-70">{DEGRADATION_NOTE}</p>
        <Link href="/ia/uso" className="btn btn-sm btn-outline mt-3">
          Ver consumo e definir alerta <IconArrowRight className="h-4 w-4" />
        </Link>
      </div>
    </div>
  );
}
