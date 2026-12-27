import "server-only";
import { redirect } from "next/navigation";
import { and, count, eq } from "drizzle-orm";
import { db } from "@/db";
import { subscriptions, users, knowledgeSources } from "@/db/schema";
import { logAudit } from "@/lib/audit";
import { withContactLock } from "@/lib/inbox/contact-lock";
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
// assinatura da empresa. O catálogo por plano vive em lib/billing (PLAN_FEATURES)
// e é EXATAMENTE o que o servidor aplica (ver companyFeatures). O que o operador
// compõe no back-office (platform_plans) é vitrine comercial de preço/composição e
// NÃO altera o gating por si só — companyFeatures não lê platform_plans. Um plano
// de assinatura com chave fora das faixas canônicas cai no padrão "profissional"
// (companyPlan via isPlan), o mesmo padrão de getOrCreateSubscription, para não
// travar contas recém-criadas. (Ligar platform_plans ao gating de verdade é um
// FINDING à parte; as chaves de FEATURE_GATES nem mapeiam 1:1 para FeatureKey.)

export async function companyPlan(companyId: string): Promise<PlanId> {
  const rows = await db
    .select({ plan: subscriptions.plan })
    .from(subscriptions)
    .where(eq(subscriptions.companyId, companyId))
    .limit(1);
  const p = rows[0]?.plan;
  return p && isPlan(p) ? p : "profissional";
}

// Teto de fontes de conhecimento do plano (limits.files). Compartilhado por todos
// os caminhos que criam uma fonte — o construtor da base (knowledge actions) e o
// atalho "pergunta sem resposta → FAQ" (ai-conversations) — para que nenhum deles
// burle o limite do plano. Mesma paridade de gating dos guardas de assento/recurso.
export async function atKnowledgeSourceCap(companyId: string): Promise<boolean> {
  const plan = await companyPlan(companyId);
  const [row] = await db.select({ n: count() }).from(knowledgeSources).where(eq(knowledgeSources.companyId, companyId));
  return Number(row?.n ?? 0) >= PLANS[plan].limits.files;
}

// Assinatura suspensa (Fase 7 §6): o operador (ou o fluxo de inadimplência em
// billing-actions.recordFailedPayment) marca subscriptions.status="suspended"
// quando o inquilino deve perder o acesso. Sem assinatura, nunca suspenso (conta
// recém-criada). "past_due" é apenas carência — mantém o acesso.
export async function tenantSuspended(companyId: string): Promise<boolean> {
  const rows = await db
    .select({ status: subscriptions.status })
    .from(subscriptions)
    .where(eq(subscriptions.companyId, companyId))
    .limit(1);
  return rows[0]?.status === "suspended";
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

// Consumir um assento (criar OU reativar usuário) é read-then-act: seatCheck conta os
// ativos e o insert/update vem depois. Dois atores agindo ao mesmo tempo (dois admins,
// duas abas do onboarding, ou onboarding + roles.ts) passavam ambos pelo teto e a
// empresa ficava acima do limite do plano (furo de faturamento). Serializa os consumos
// de assento por empresa no mesmo advisory lock e reconta sob a trava, já enxergando o
// assento que o outro pedido acabou de gravar. Chave única ("seats") para todos os
// caminhos de consumo contenderem entre si. Devolve true quando o teto barrou (over).
export async function underSeatCap(
  companyId: string,
  limit: number,
  consume: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<void>,
): Promise<boolean> {
  let over = false;
  await withContactLock(companyId, "seats", async (tx) => {
    const [row] = await tx.select({ n: count() }).from(users).where(and(eq(users.companyId, companyId), eq(users.active, true)));
    if (Number(row?.n ?? 0) >= limit) {
      over = true;
      return;
    }
    await consume(tx);
  });
  return over;
}
