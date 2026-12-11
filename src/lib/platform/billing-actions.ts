"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { companies, subscriptions, invoices } from "@/db/schema";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { logPlatformAudit } from "@/lib/platform/audit";
import { clampCredit, dunningLabel, nextDunningStage, dunningShouldSuspend } from "@/lib/platform/billing";

async function requireBillingOp(action: string) {
  const op = await requireOperator();
  if (!canOp(op.role, "billing.manage")) {
    await logPlatformAudit(op, { action: "access.denied", targetType: "capability", targetLabel: "faturamento", detail: `Tentou ${action} sem permissão.` });
    throw new Error("Acesso negado.");
  }
  return op;
}

async function tenantName(companyId: string): Promise<string | null> {
  const r = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, companyId)).limit(1);
  return r[0]?.name ?? null;
}

// Repete a cobrança de uma fatura em aberto/falha (simulação do retry do Stripe):
// marca como paga. Auditado.
export async function retryInvoice(formData: FormData): Promise<void> {
  const op = await requireBillingOp("repetir uma fatura");
  const invoiceId = String(formData.get("invoiceId") ?? "");
  if (!invoiceId) redirect("/operador/faturamento");
  const inv = (await db.select({ id: invoices.id, companyId: invoices.companyId, reference: invoices.reference, status: invoices.status }).from(invoices).where(eq(invoices.id, invoiceId)).limit(1))[0];
  if (!inv) redirect("/operador/faturamento");
  if (inv.status === "paid") redirect(`/operador/faturamento/${inv.companyId}`);
  const name = await tenantName(inv.companyId);

  await db.update(invoices).set({ status: "paid", paidAt: new Date() }).where(eq(invoices.id, invoiceId));
  await logPlatformAudit(op, { action: "billing.invoice_retry", targetType: "tenant", targetCompanyId: inv.companyId, targetLabel: name, detail: `Repetiu a cobrança da fatura "${inv.reference}" de ${name} (marcada como paga).` });
  revalidatePath(`/operador/faturamento/${inv.companyId}`);
  revalidatePath("/operador/faturamento");
  redirect(`/operador/faturamento/${inv.companyId}?saved=retry`);
}

// Aplica crédito/desconto (centavos) na assinatura, com motivo. Auditado.
export async function applyCredit(formData: FormData): Promise<void> {
  const op = await requireBillingOp("aplicar crédito");
  const companyId = String(formData.get("companyId") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  const amount = clampCredit(Number(formData.get("amountCents")));
  if (!companyId) redirect("/operador/faturamento");
  const name = await tenantName(companyId);
  if (!name) redirect("/operador/faturamento");
  if (!reason) redirect(`/operador/faturamento/${companyId}?err=motivo`);

  const existing = await db.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  if (!existing[0]) redirect(`/operador/faturamento/${companyId}?err=semassinatura`);

  await db.update(subscriptions).set({ discountCents: amount, updatedAt: new Date() }).where(eq(subscriptions.companyId, companyId));
  await logPlatformAudit(op, { action: "billing.credit", targetType: "tenant", targetCompanyId: companyId, targetLabel: name, reason, detail: `Aplicou crédito/desconto de ${(amount / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} em ${name}.` });
  revalidatePath(`/operador/faturamento/${companyId}`);
  redirect(`/operador/faturamento/${companyId}?saved=credit`);
}

// Processa uma falha de pagamento: avança a escada de dunning e, esgotada,
// suspende a conta. A primeira falha marca a fatura em aberto como falha.
export async function recordFailedPayment(formData: FormData): Promise<void> {
  const op = await requireBillingOp("registrar falha de pagamento");
  const companyId = String(formData.get("companyId") ?? "");
  if (!companyId) redirect("/operador/faturamento");
  const name = await tenantName(companyId);
  const sub = (await db.select({ id: subscriptions.id, status: subscriptions.status, dunningStage: subscriptions.dunningStage, pastDueSince: subscriptions.pastDueSince }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1))[0];
  if (!name || !sub) redirect(`/operador/faturamento/${companyId}?err=semassinatura`);

  if (dunningShouldSuspend(sub.dunningStage)) {
    await db.update(subscriptions).set({ status: "suspended", updatedAt: new Date() }).where(eq(subscriptions.companyId, companyId));
    await logPlatformAudit(op, { action: "billing.dunning_suspend", targetType: "tenant", targetCompanyId: companyId, targetLabel: name, detail: `Esgotada a cobrança de atraso, suspendeu ${name} por inadimplência.` });
    redirect(`/operador/faturamento/${companyId}?saved=suspend`);
  }

  const stage = nextDunningStage(sub.dunningStage);
  await db
    .update(subscriptions)
    .set({ status: "past_due", dunningStage: stage, pastDueSince: sub.pastDueSince ?? new Date(), updatedAt: new Date() })
    .where(eq(subscriptions.companyId, companyId));
  // A primeira falha marca a fatura em aberto mais recente como falha.
  const open = (await db.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.status, "open"))).orderBy(desc(invoices.issuedAt)).limit(1))[0];
  if (open) await db.update(invoices).set({ status: "failed" }).where(eq(invoices.id, open.id));

  await logPlatformAudit(op, { action: "billing.dunning", targetType: "tenant", targetCompanyId: companyId, targetLabel: name, detail: `Falha de pagamento de ${name}: ${dunningLabel(stage)}.` });
  revalidatePath(`/operador/faturamento/${companyId}`);
  revalidatePath("/operador/faturamento");
  redirect(`/operador/faturamento/${companyId}?saved=dunning`);
}

// Resolve a inadimplência: volta pra ativa, zera o dunning e quita as faturas
// em aberto/falha.
export async function resolveDunning(formData: FormData): Promise<void> {
  const op = await requireBillingOp("resolver inadimplência");
  const companyId = String(formData.get("companyId") ?? "");
  if (!companyId) redirect("/operador/faturamento");
  const name = await tenantName(companyId);
  const sub = (await db.select({ id: subscriptions.id }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1))[0];
  if (!name || !sub) redirect(`/operador/faturamento/${companyId}?err=semassinatura`);

  await db.update(subscriptions).set({ status: "active", dunningStage: 0, pastDueSince: null, updatedAt: new Date() }).where(eq(subscriptions.companyId, companyId));
  await db.update(invoices).set({ status: "paid", paidAt: new Date() }).where(and(eq(invoices.companyId, companyId), inArray(invoices.status, ["open", "failed"])));

  await logPlatformAudit(op, { action: "billing.dunning_resolve", targetType: "tenant", targetCompanyId: companyId, targetLabel: name, detail: `Resolveu a inadimplência de ${name}: assinatura reativada e faturas quitadas.` });
  revalidatePath(`/operador/faturamento/${companyId}`);
  revalidatePath("/operador/faturamento");
  redirect(`/operador/faturamento/${companyId}?saved=resolve`);
}
