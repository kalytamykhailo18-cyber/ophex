"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { aiRoutingSettings, subscriptions } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import {
  applyPreference,
  clampToPlan,
  isPreference,
  isTier,
  isRetrievalDepth,
  preferenceLabel,
  DEFAULT_ROUTING,
  type RoutingConfig,
} from "@/lib/ai-routing";
import type { CurrentUser } from "@/lib/auth";
import type { PlanId } from "@/lib/billing";

// Controle de custo é administração da conta → gate settings.view (dono/admin;
// gerente NÃO tem), coerente com "RBAC: admin/owner" da spec 11.8.
const CAP = "settings.view" as const;

function audit(user: CurrentUser) {
  return { id: user.id, name: user.name, companyId: user.companyId };
}

async function companyPlan(companyId: string): Promise<PlanId> {
  const rows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  return (rows[0]?.plan as PlanId) ?? "profissional";
}

async function loadSettings(companyId: string): Promise<RoutingConfig> {
  const [row] = await db.select().from(aiRoutingSettings).where(eq(aiRoutingSettings.companyId, companyId)).limit(1);
  if (!row) return { ...DEFAULT_ROUTING };
  return {
    preference: row.preference,
    simpleTier: row.simpleTier,
    replyTier: row.replyTier,
    complexTier: row.complexTier,
    cachingEnabled: row.cachingEnabled,
    retrievalDepth: row.retrievalDepth,
  };
}

async function persist(user: CurrentUser, cfg: RoutingConfig) {
  await db
    .insert(aiRoutingSettings)
    .values({
      companyId: user.companyId,
      preference: cfg.preference,
      simpleTier: cfg.simpleTier,
      replyTier: cfg.replyTier,
      complexTier: cfg.complexTier,
      cachingEnabled: cfg.cachingEnabled,
      retrievalDepth: cfg.retrievalDepth,
      updatedBy: user.id,
      updatedByName: user.name,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: aiRoutingSettings.companyId,
      set: {
        preference: cfg.preference,
        simpleTier: cfg.simpleTier,
        replyTier: cfg.replyTier,
        complexTier: cfg.complexTier,
        cachingEnabled: cfg.cachingEnabled,
        retrievalDepth: cfg.retrievalDepth,
        updatedBy: user.id,
        updatedByName: user.name,
        updatedAt: new Date(),
      },
    });
  revalidatePath("/ia/roteamento");
}

// Aplica um preset em linguagem de resultado (favorecer custo / equilíbrio /
// favorecer qualidade), rebaixado ao que o plano permite.
export async function applyRoutingPreset(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const pref = String(formData.get("preference") ?? "");
  if (!isPreference(pref)) return;

  const plan = await companyPlan(user.companyId);
  const { config } = clampToPlan(applyPreference(pref), plan);
  await persist(user, config);
  await logAudit(audit(user), {
    action: "ai.routing.preset",
    targetType: "ai_routing",
    targetLabel: preferenceLabel(pref),
    detail: `Definiu o roteamento de IA como "${preferenceLabel(pref)}"`,
  });
  // Redireciona para o caminho limpo: o preset aplicado já se reflete no botão
  // ativo, e isso evita que um ?saved=1 de um salvamento anterior fique preso na
  // URL mostrando um aviso "salvo" desatualizado.
  redirect("/ia/roteamento");
}

// Ajuste fino (para admins que querem os botões): níveis por tarefa, cache e
// profundidade de recuperação. Qualquer nível acima do plano é rebaixado.
export async function saveAdvancedRouting(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const current = await loadSettings(user.companyId);
  const plan = await companyPlan(user.companyId);

  const simpleTier = String(formData.get("simpleTier") ?? "");
  const replyTier = String(formData.get("replyTier") ?? "");
  const complexTier = String(formData.get("complexTier") ?? "");
  const retrievalDepth = String(formData.get("retrievalDepth") ?? "");

  const next: RoutingConfig = {
    preference: current.preference,
    simpleTier: isTier(simpleTier) ? simpleTier : current.simpleTier,
    replyTier: isTier(replyTier) ? replyTier : current.replyTier,
    complexTier: isTier(complexTier) ? complexTier : current.complexTier,
    cachingEnabled: formData.get("cachingEnabled") === "on",
    retrievalDepth: isRetrievalDepth(retrievalDepth) ? retrievalDepth : current.retrievalDepth,
  };

  const { config } = clampToPlan(next, plan);
  await persist(user, config);
  await logAudit(audit(user), {
    action: "ai.routing.advanced",
    targetType: "ai_routing",
    targetLabel: "Roteamento avançado",
    detail: `Ajustou o roteamento de IA (triagem ${config.simpleTier}, resposta ${config.replyTier}, complexo ${config.complexTier}, recuperação ${config.retrievalDepth}, cache ${config.cachingEnabled ? "ligado" : "desligado"})`,
  });
  redirect("/ia/roteamento?saved=1");
}
