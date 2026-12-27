"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, desc, eq, inArray, ne, or, isNotNull } from "drizzle-orm";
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

  // Compare-and-set no status observado (só marca paga a fatura que AINDA não está
  // paga) + RETURNING: a checagem inv.status acima é read-then-write — dois cliques
  // (ou reprocessos) concorrentes passavam ambos e gravavam DUAS trilhas "Repetiu a
  // cobrança" para uma única fatura. Só o vencedor audita; o perdedor (0 linhas) sai
  // sem re-auditar. Mesmo padrão do recordFailedPayment/resolveDunning neste arquivo.
  const paid = await db
    .update(invoices)
    .set({ status: "paid", paidAt: new Date() })
    .where(and(eq(invoices.id, invoiceId), ne(invoices.status, "paid")))
    .returning({ id: invoices.id });
  if (paid.length > 0) {
    await logPlatformAudit(op, { action: "billing.invoice_retry", targetType: "tenant", targetCompanyId: inv.companyId, targetLabel: name, detail: `Repetiu a cobrança da fatura "${inv.reference}" de ${name} (marcada como paga).` });
  }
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
    // Compare-and-set: só suspende/audita se ainda não estiver suspensa. Sem o gate,
    // um duplo-clique (ou reprocesso) gravava duas vezes "suspendeu por inadimplência".
    const suspended = await db
      .update(subscriptions)
      .set({ status: "suspended", updatedAt: new Date() })
      .where(and(eq(subscriptions.companyId, companyId), ne(subscriptions.status, "suspended")))
      .returning({ id: subscriptions.id });
    if (suspended.length > 0) {
      await logPlatformAudit(op, { action: "billing.dunning_suspend", targetType: "tenant", targetCompanyId: companyId, targetLabel: name, detail: `Esgotada a cobrança de atraso, suspendeu ${name} por inadimplência.` });
    }
    // Revalida ANTES de redirecionar (igual ao ramo de não-suspensão abaixo): sem
    // isto, o operador cai na página de detalhe ainda com o render em cache mostrando
    // "em atraso"/past_due em vez de "suspensa", e a lista de faturamento fica velha.
    revalidatePath(`/operador/faturamento/${companyId}`);
    revalidatePath("/operador/faturamento");
    redirect(`/operador/faturamento/${companyId}?saved=suspend`);
  }

  const stage = nextDunningStage(sub.dunningStage);
  // Compare-and-set no estágio observado: a escada de dunning é um read-then-write.
  // Duas chamadas concorrentes (duplo-clique/reprocesso) liam o mesmo estágio N e
  // ambas gravavam N+1 cegamente, avançando só um passo para duas falhas e gravando
  // DUAS escaladas na trilha. Gatear em dunning_stage = N garante que só uma vença;
  // a perdedora (0 linhas) não reescala nem remarca fatura nem re-audita.
  const advanced = await db
    .update(subscriptions)
    .set({ status: "past_due", dunningStage: stage, pastDueSince: sub.pastDueSince ?? new Date(), updatedAt: new Date() })
    .where(and(eq(subscriptions.companyId, companyId), eq(subscriptions.dunningStage, sub.dunningStage)))
    .returning({ id: subscriptions.id });

  if (advanced.length > 0) {
    // A falha marca a fatura em aberto mais recente como falha (só a vencedora).
    const open = (await db.select({ id: invoices.id }).from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.status, "open"))).orderBy(desc(invoices.issuedAt)).limit(1))[0];
    if (open) await db.update(invoices).set({ status: "failed" }).where(eq(invoices.id, open.id));
    await logPlatformAudit(op, { action: "billing.dunning", targetType: "tenant", targetCompanyId: companyId, targetLabel: name, detail: `Falha de pagamento de ${name}: ${dunningLabel(stage)}.` });
  }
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

  // Só audita quando houve algo REAL a resolver: a assinatura saiu de um estado de
  // inadimplência, OU havia faturas em aberto/falha para quitar. Sem o gate, um
  // duplo-clique numa conta já em dia gravava um "Resolveu a inadimplência" falso.
  const reactivated = await db
    .update(subscriptions)
    .set({ status: "active", dunningStage: 0, pastDueSince: null, updatedAt: new Date() })
    .where(and(eq(subscriptions.companyId, companyId), or(ne(subscriptions.status, "active"), ne(subscriptions.dunningStage, 0), isNotNull(subscriptions.pastDueSince))))
    .returning({ id: subscriptions.id });
  const settled = await db
    .update(invoices)
    .set({ status: "paid", paidAt: new Date() })
    .where(and(eq(invoices.companyId, companyId), inArray(invoices.status, ["open", "failed"])))
    .returning({ id: invoices.id });

  if (reactivated.length > 0 || settled.length > 0) {
    await logPlatformAudit(op, { action: "billing.dunning_resolve", targetType: "tenant", targetCompanyId: companyId, targetLabel: name, detail: `Resolveu a inadimplência de ${name}: assinatura reativada e faturas quitadas.` });
  }
  revalidatePath(`/operador/faturamento/${companyId}`);
  revalidatePath("/operador/faturamento");
  redirect(`/operador/faturamento/${companyId}?saved=resolve`);
}
