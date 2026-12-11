import "server-only";
import { redirect } from "next/navigation";
import { and, count, eq } from "drizzle-orm";
import { db } from "@/db";
import { subscriptions, users } from "@/db/schema";
import { logAudit } from "@/lib/audit";
import {
  PLAN_FEATURES,
  minPlanForFeature,
  FEATURE_LABEL,
  PLANS,
  isPlan,
  type FeatureKey,
  type PlanId,
} from "@/lib/billing";
import type { CurrentUser } from "@/lib/auth";

// Entitlements (Fase 7 §6.1): os recursos liberados dependem do plano da
// assinatura da empresa. O catálogo por plano vive em lib/billing (PLAN_FEATURES);
// se o operador compôs um plano no back-office (platform_plans) com a mesma chave,
// a lista dele tem precedência. Sem assinatura, assume "profissional" (o mesmo
// padrão de getOrCreateSubscription) para não travar contas recém-criadas.

export async function companyPlan(companyId: string): Promise<PlanId> {
  const rows = await db
    .select({ plan: subscriptions.plan })
    .from(subscriptions)
    .where(eq(subscriptions.companyId, companyId))
    .limit(1);
  const p = rows[0]?.plan;
  return p && isPlan(p) ? p : "profissional";
}

// Conjunto de recursos liberados para a empresa, pela faixa do plano (catálogo
// canônico PLAN_FEATURES em lib/billing). É a MESMA fonte que a tela de
// assinatura usa, então o que a tela mostra como incluído é o que o servidor
// libera. (O catálogo comercial do back-office em platform_plans é a vitrine de
// preços/composição do operador; a aplicação das faixas ao inquilino é esta.)
export async function companyFeatures(companyId: string): Promise<Set<FeatureKey>> {
  const plan = await companyPlan(companyId);
  return new Set(PLAN_FEATURES[plan]);
}

export async function hasFeature(companyId: string, key: FeatureKey): Promise<boolean> {
  return (await companyFeatures(companyId)).has(key);
}

// Mensagem de bloqueio padrão: o que falta e qual plano libera.
export function featureUpgradeMessage(key: FeatureKey): string {
  const min = minPlanForFeature(key);
  return `${FEATURE_LABEL[key]} faz parte do plano ${PLANS[min].name}. Faça upgrade para liberar.`;
}

// Página: se a empresa não tem o recurso, manda para a assinatura com o aviso.
// (Mesma filosofia de requireCap: nunca um 404 em branco.)
export async function requireFeature(user: CurrentUser, key: FeatureKey): Promise<void> {
  if (!(await hasFeature(user.companyId, key))) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "plan.feature_blocked", targetType: "feature", targetLabel: key, detail: `Tentou acessar "${FEATURE_LABEL[key]}" sem o plano que libera.` },
    );
    redirect(`/configuracoes/assinatura?bloqueado=${key}`);
  }
}

// Ação (escrita): barra com erro em vez de redirecionar. Audita a tentativa.
export async function assertFeature(user: CurrentUser, key: FeatureKey): Promise<void> {
  if (!(await hasFeature(user.companyId, key))) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "plan.feature_blocked", targetType: "feature", targetLabel: key, detail: `Tentou uma ação de "${FEATURE_LABEL[key]}" sem o plano que libera.` },
    );
    throw new Error(featureUpgradeMessage(key));
  }
}

// Variante que não lança: útil quando a ação quer degradar graciosamente e
// devolver uma mensagem ao formulário em vez de estourar.
export async function checkFeature(companyId: string, key: FeatureKey): Promise<{ ok: boolean; message?: string }> {
  if (await hasFeature(companyId, key)) return { ok: true };
  return { ok: false, message: featureUpgradeMessage(key) };
}

// ---- Limite de assentos (usuários ativos) por plano (Fase 7 §6.2) ------------
// Checagem no servidor com mensagem clara ao atingir o teto (spec 9.3).
export async function seatCheck(companyId: string): Promise<{ ok: boolean; used: number; limit: number; message?: string }> {
  const plan = await companyPlan(companyId);
  const limit = PLANS[plan].limits.users;
  const [row] = await db
    .select({ n: count() })
    .from(users)
    .where(and(eq(users.companyId, companyId), eq(users.active, true)));
  const used = Number(row?.n ?? 0);
  if (used >= limit) {
    return {
      ok: false,
      used,
      limit,
      message: `O plano ${PLANS[plan].name} permite ${limit} usuário(s) ativo(s) e você já tem ${used}. Desative alguém ou faça upgrade para adicionar mais.`,
    };
  }
  return { ok: true, used, limit };
}
