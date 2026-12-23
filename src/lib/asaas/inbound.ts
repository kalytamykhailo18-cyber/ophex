import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations, payments, paymentEvents, appointments, settlements } from "@/db/schema";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { logAudit } from "@/lib/audit";
import { brl } from "@/lib/format";

/**
 * Entrada do webhook do Asaas (Fase 4 §3). O Asaas chama
 * /api/webhooks/asaas/<webhookToken> a cada evento de cobrança. O webhook — e NÃO
 * um estado otimista do cliente — é a fonte da verdade: só ele confirma o
 * pagamento e libera/confirma a consulta vinculada. Em sandbox a carga é confiada
 * pelo token da URL (UUID não adivinhável), como o verifyToken dos canais de
 * WhatsApp; em live o Asaas também assina, caminho que fica pronto atrás da mesma
 * interface. Toda escrita é limitada ao inquilino dono do token (companyId).
 */

export type AsaasWebhookCompany = { companyId: string; mode: string };

// Resolve o inquilino dono do token do webhook (ou null se desconhecido).
export async function resolveWebhookCompany(token: string): Promise<AsaasWebhookCompany | null> {
  if (!token) return null;
  const [row] = await db
    .select({ companyId: integrations.companyId, mode: integrations.mode, status: integrations.status })
    .from(integrations)
    .where(and(eq(integrations.key, "asaas"), eq(integrations.webhookToken, token)))
    .limit(1);
  if (!row || row.status === "not_connected") return null;
  return { companyId: row.companyId, mode: row.mode };
}

type AsaasPayment = { id?: string; externalReference?: string; value?: number; status?: string };
// Repasse/lote do provedor (spec §5.2): o Asaas transfere o líquido recebido em
// lotes; o evento traz a referência, o valor e as cobranças incluídas.
type AsaasTransfer = { reference?: string; value?: number; settledAt?: string; payments?: string[] };
type AsaasPayload = { event?: string; payment?: AsaasPayment; transfer?: AsaasTransfer };

// Localiza o nosso pagamento pelo id da cobrança no Asaas ou pela referência
// externa (nosso payments.id), sempre dentro do inquilino.
async function findPayment(companyId: string, p: AsaasPayment) {
  if (p.id) {
    const [byCharge] = await db
      .select({ id: payments.id, status: payments.status, amountCents: payments.amountCents, appointmentId: payments.appointmentId, patientId: payments.patientId })
      .from(payments)
      .where(and(eq(payments.companyId, companyId), eq(payments.asaasChargeId, p.id)))
      .limit(1);
    if (byCharge) return byCharge;
  }
  if (p.externalReference) {
    const [byRef] = await db
      .select({ id: payments.id, status: payments.status, amountCents: payments.amountCents, appointmentId: payments.appointmentId, patientId: payments.patientId })
      .from(payments)
      .where(and(eq(payments.companyId, companyId), eq(payments.id, p.externalReference)))
      .limit(1);
    if (byRef) return byRef;
  }
  return null;
}

const OPEN = new Set(["pending", "sent", "awaiting", "partially_paid", "failed"]);

async function sysEvent(companyId: string, paymentId: string, type: string, label: string, detail: string | null, amountCents: number | null) {
  await db.insert(paymentEvents).values({
    companyId,
    paymentId,
    type: type as (typeof paymentEvents.$inferInsert)["type"],
    label,
    detail,
    amountCents,
    actorId: null,
    actorName: null,
  });
}

export type AsaasEventResult = { handled: boolean; action?: string; paymentId?: string; settlementId?: string; reconciled?: number };

// Processa um evento do Asaas. Confirma pagamento (e libera a consulta), registra
// estorno, vencimento etc. Idempotente: um pagamento já quitado ignora novo
// PAYMENT_RECEIVED. Nunca confirma uma consulta sem o pagamento correspondente.
export async function handleAsaasEvent(company: AsaasWebhookCompany, payload: AsaasPayload): Promise<AsaasEventResult> {
  const event = String(payload.event ?? "");

  // §5.2: repasse/lote do provedor. Cria o settlement e concilia as cobranças
  // pagas que ele inclui (por asaasChargeId), dentro do inquilino. É assim que os
  // lotes chegam do Asaas automaticamente, sem lançamento manual.
  if (event === "TRANSFER_CREATED" || event === "PAYMENT_TRANSFERRED") {
    const t = payload.transfer ?? {};
    const chargeIds = Array.isArray(t.payments) ? t.payments.filter((x) => typeof x === "string") : [];
    // Resolve cada cobrança paga do lote (por asaasChargeId), dentro do inquilino.
    const byCharge: { id: string; clinicId: string }[] = [];
    for (const cid of chargeIds) {
      const [row] = await db
        .select({ id: payments.id, clinicId: payments.clinicId })
        .from(payments)
        .where(and(eq(payments.companyId, company.companyId), eq(payments.asaasChargeId, cid), eq(payments.status, "paid")))
        .limit(1);
      if (row) byCharge.push(row);
    }
    const clinicId = byCharge[0]?.clinicId;
    if (!clinicId) return { handled: true, action: "transfer-empty" };
    const valueCents = typeof t.value === "number" ? Math.round(t.value * 100) : 0;
    const [settlement] = await db
      .insert(settlements)
      .values({
        companyId: company.companyId,
        clinicId,
        provider: "asaas",
        reference: t.reference || `Repasse Asaas ${new Date().toISOString().slice(0, 10)}`,
        amountCents: valueCents,
        settledAt: t.settledAt || new Date().toISOString().slice(0, 10),
        createdBy: null,
      })
      .returning({ id: settlements.id });
    for (const row of byCharge) {
      await db.update(payments).set({ settlementId: settlement.id }).where(eq(payments.id, row.id));
    }
    return { handled: true, action: "transfer", settlementId: settlement.id, reconciled: byCharge.length } as AsaasEventResult;
  }

  const p = payload.payment ?? {};
  const charge = await findPayment(company.companyId, p);
  if (!charge) return { handled: false };

  switch (event) {
    case "PAYMENT_RECEIVED":
    case "PAYMENT_CONFIRMED": {
      if (!OPEN.has(charge.status)) return { handled: true, action: "ignored", paymentId: charge.id };
      await db.update(payments).set({ status: "paid", paidAt: new Date(), amountPaidCents: charge.amountCents, statusReason: "Confirmado pelo webhook do Asaas" }).where(eq(payments.id, charge.id));
      // Fonte da verdade: só o webhook confirma a consulta pendente de pagamento.
      if (charge.appointmentId) {
        await db
          .update(appointments)
          .set({ status: "confirmed" })
          .where(and(eq(appointments.id, charge.appointmentId), eq(appointments.companyId, company.companyId), eq(appointments.status, "pending_payment")));
      }
      // Fase 7 §1.5: conversão Purchase para a Meta CAPI (respeita consentimento).
      await enqueueCapiEvent(company.companyId, { eventName: "Purchase", patientId: charge.patientId, valueCents: charge.amountCents, sourceType: "payment", sourceId: charge.id });
      await sysEvent(company.companyId, charge.id, "paid", "Pagamento confirmado (webhook Asaas)", "Consulta vinculada confirmada automaticamente.", charge.amountCents);
      // Trilha de auditoria: a confirmação automática também é registrada (ator de
      // sistema, sem usuário), para o pagamento confirmado pelo webhook ficar na
      // auditoria como qualquer ação manual — exigência do portão da Fase 8 §4.
      await logAudit({ id: null, name: "Webhook Asaas", companyId: company.companyId }, { action: "payment.paid_webhook", targetType: "payment", targetId: charge.id, detail: `Webhook do Asaas confirmou ${brl(charge.amountCents)}${charge.appointmentId ? " e confirmou a consulta vinculada" : ""}.` });
      return { handled: true, action: "paid", paymentId: charge.id };
    }
    case "PAYMENT_REFUNDED": {
      if (charge.status !== "paid" && charge.status !== "partially_refunded") return { handled: true, action: "ignored", paymentId: charge.id };
      await db.update(payments).set({ status: "refunded", refundedAt: new Date(), amountRefundedCents: charge.amountCents, statusReason: "Estorno confirmado pelo webhook do Asaas" }).where(eq(payments.id, charge.id));
      await sysEvent(company.companyId, charge.id, "refunded", "Estorno confirmado (webhook Asaas)", null, charge.amountCents);
      await logAudit({ id: null, name: "Webhook Asaas", companyId: company.companyId }, { action: "payment.refunded_webhook", targetType: "payment", targetId: charge.id, detail: `Webhook do Asaas confirmou o estorno de ${brl(charge.amountCents)}.` });
      return { handled: true, action: "refunded", paymentId: charge.id };
    }
    case "PAYMENT_OVERDUE": {
      if (!OPEN.has(charge.status)) return { handled: true, action: "ignored", paymentId: charge.id };
      await sysEvent(company.companyId, charge.id, "overdue", "Cobrança vencida (webhook Asaas)", "Pagamento não recebido até o vencimento.", null);
      return { handled: true, action: "overdue", paymentId: charge.id };
    }
    default:
      return { handled: false };
  }
}
