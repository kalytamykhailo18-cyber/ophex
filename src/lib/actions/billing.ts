"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { subscriptions, invoices } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { brl } from "@/lib/format";
import { PLANS, isPlan, planDelta, isOverLimit, METER_LABEL, type PlanId, type MeterKey } from "@/lib/billing";
import { getUsage } from "@/lib/billing-usage";
import type { CurrentUser } from "@/lib/auth";

const BILLING = "billing.manage" as const;
export type BillingState = { error?: string; ok?: boolean; info?: string } | undefined;

function monthFromNow(n: number): Date {
  const d = new Date();
  d.setMonth(d.getMonth() + n);
  return d;
}
function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function requireBilling(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, BILLING);
  return user;
}

async function loadSub(companyId: string) {
  const rows = await db.select().from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  return rows[0] ?? null;
}

// Garante que a empresa tenha uma assinatura (cria em teste de 14 dias do plano
// Profissional se faltar) e devolve a linha. Idempotente (companyId é único).
export async function getOrCreateSubscription() {
  const user = await requireBilling();
  const existing = await loadSub(user.companyId);
  if (existing) return existing;

  const trialEnds = monthFromNow(0);
  trialEnds.setDate(trialEnds.getDate() + 14);
  await db
    .insert(subscriptions)
    .values({ companyId: user.companyId, plan: "profissional", status: "trialing", priceCents: PLANS.profissional.priceCents, trialEndsAt: trialEnds, currentPeriodEnd: trialEnds })
    .onConflictDoNothing({ target: subscriptions.companyId });
  const sub = await loadSub(user.companyId);
  // Primeira fatura (período de teste), para o histórico não nascer vazio.
  if (sub) {
    const existingInv = await db.select({ id: invoices.id }).from(invoices).where(eq(invoices.subscriptionId, sub.id)).limit(1);
    if (existingInv.length === 0) {
      await db.insert(invoices).values({
        companyId: user.companyId,
        subscriptionId: sub.id,
        reference: `Período de teste · ${PLANS.profissional.name}`,
        amountCents: 0,
        status: "paid",
        periodStart: isoDate(new Date()),
        periodEnd: isoDate(trialEnds),
        paidAt: new Date(),
      });
    }
  }
  return sub!;
}

// Mudar de plano. A prévia (o que cada plano inclui) fica visível nos cartões;
// aqui validamos: um downgrade que estoura os limites do plano menor é recusado
// com a lista do que reduzir antes (spec 9.3).
export async function changePlan(_prev: BillingState, formData: FormData): Promise<BillingState> {
  const user = await requireBilling();
  const target = String(formData.get("plan") ?? "");
  if (!isPlan(target)) return { error: "Plano inválido." };
  const sub = await loadSub(user.companyId);
  if (!sub) return { error: "Assinatura não encontrada." };
  if (sub.plan === target) return { info: "Este já é o plano atual." };

  const delta = planDelta(sub.plan as PlanId, target);
  if (delta === "downgrade") {
    const usage = await getUsage(user);
    const limits = PLANS[target].limits;
    const over: string[] = [];
    (Object.keys(limits) as MeterKey[]).forEach((k) => {
      if (isOverLimit(usage[k], limits[k])) over.push(`${METER_LABEL[k]} (${usage[k]}/${limits[k]})`);
    });
    if (over.length > 0) {
      return { error: `Para descer ao plano ${PLANS[target].name}, reduza antes: ${over.join("; ")}.` };
    }
  }

  await db
    .update(subscriptions)
    .set({ plan: target, priceCents: PLANS[target].priceCents, status: sub.status === "canceled" ? "active" : sub.status, updatedAt: new Date() })
    .where(eq(subscriptions.id, sub.id));
  // Fatura da mudança (prorrateio real é da Fase 4/Stripe).
  await db.insert(invoices).values({
    companyId: user.companyId,
    subscriptionId: sub.id,
    reference: `Mudança para ${PLANS[target].name}`,
    amountCents: PLANS[target].priceCents,
    status: "paid",
    periodStart: isoDate(new Date()),
    periodEnd: isoDate(monthFromNow(1)),
    paidAt: new Date(),
  });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "billing.change_plan", targetType: "subscription", targetId: sub.id, detail: `Mudou o plano (${delta}) para ${PLANS[target].name} (${brl(PLANS[target].priceCents)}/mês)` });
  revalidatePath("/configuracoes/assinatura");
  return { ok: true, info: `Plano alterado para ${PLANS[target].name}.` };
}

export async function updatePaymentMethod(formData: FormData): Promise<void> {
  const user = await requireBilling();
  const sub = await loadSub(user.companyId);
  if (!sub) return;
  const brand = String(formData.get("brand") ?? "").trim() || "Cartão";
  const last4 = String(formData.get("last4") ?? "").replace(/\D/g, "").slice(-4);
  if (last4.length !== 4) return;
  await db.update(subscriptions).set({ paymentBrand: brand, paymentLast4: last4, updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "billing.payment_method", targetType: "subscription", targetId: sub.id, detail: `Atualizou o meio de pagamento (${brand} •••• ${last4})` });
  revalidatePath("/configuracoes/assinatura");
}

// Cancelar ao fim do período (reversível até lá, spec 9.3).
export async function cancelSubscription(formData: FormData): Promise<void> {
  const user = await requireBilling();
  const sub = await loadSub(user.companyId);
  if (!sub || sub.cancelAtPeriodEnd) return;
  await db.update(subscriptions).set({ cancelAtPeriodEnd: true, canceledAt: new Date(), updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "billing.cancel", targetType: "subscription", targetId: sub.id, detail: "Agendou o cancelamento para o fim do período" });
  revalidatePath("/configuracoes/assinatura");
}

export async function reactivateSubscription(formData: FormData): Promise<void> {
  const user = await requireBilling();
  const sub = await loadSub(user.companyId);
  if (!sub || !sub.cancelAtPeriodEnd) return;
  await db.update(subscriptions).set({ cancelAtPeriodEnd: false, canceledAt: null, updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "billing.reactivate", targetType: "subscription", targetId: sub.id, detail: "Reativou a assinatura (cancelamento desfeito)" });
  revalidatePath("/configuracoes/assinatura");
}

// Falha de pagamento da assinatura -> past_due + dunning (spec 9.3). Simula o
// webhook de falha do Stripe; cria uma fatura em falha.
export async function simulateFailedPayment(formData: FormData): Promise<void> {
  const user = await requireBilling();
  const sub = await loadSub(user.companyId);
  if (!sub) return;
  await db.update(subscriptions).set({ status: "past_due", pastDueSince: new Date(), updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
  await db.insert(invoices).values({ companyId: user.companyId, subscriptionId: sub.id, reference: `Cobrança da assinatura (${PLANS[sub.plan as PlanId].name})`, amountCents: sub.priceCents, status: "failed", periodStart: isoDate(new Date()), periodEnd: isoDate(monthFromNow(1)) });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "billing.payment_failed", targetType: "subscription", targetId: sub.id, detail: "Falha no pagamento da assinatura (em atraso / dunning)" });
  revalidatePath("/configuracoes/assinatura");
}

// Regularizar o pagamento em atraso -> volta a ativa; quita a fatura em falha.
export async function resolvePastDue(formData: FormData): Promise<void> {
  const user = await requireBilling();
  const sub = await loadSub(user.companyId);
  if (!sub || sub.status !== "past_due") return;
  await db.update(subscriptions).set({ status: "active", pastDueSince: null, updatedAt: new Date() }).where(eq(subscriptions.id, sub.id));
  await db.update(invoices).set({ status: "paid", paidAt: new Date() }).where(and(eq(invoices.subscriptionId, sub.id), eq(invoices.status, "failed")));
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "billing.payment_resolved", targetType: "subscription", targetId: sub.id, detail: "Regularizou o pagamento da assinatura" });
  revalidatePath("/configuracoes/assinatura");
}
