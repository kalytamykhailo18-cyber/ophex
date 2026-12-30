import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { integrations, payments, paymentEvents, appointments, settlements } from "@/db/schema";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { emitNotificationByCap } from "@/lib/notify";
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

// Forma de UUID — usado para só comparar externalReference contra payments.id
// (coluna uuid) quando o valor é de fato um UUID (ver findPayment).
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Localiza o nosso pagamento pelo id da cobrança no Asaas ou pela referência
// externa (nosso payments.id), sempre dentro do inquilino.
async function findPayment(companyId: string, p: AsaasPayment) {
  if (p.id) {
    const [byCharge] = await db
      .select({ id: payments.id, status: payments.status, amountCents: payments.amountCents, appointmentId: payments.appointmentId, patientId: payments.patientId, clinicId: payments.clinicId })
      .from(payments)
      .where(and(eq(payments.companyId, companyId), eq(payments.asaasChargeId, p.id)))
      .limit(1);
    if (byCharge) return byCharge;
  }
  // externalReference casa com o id (UUID) do NOSSO pagamento. Só consulta quando
  // o valor tem forma de UUID: payments.id é coluna uuid, então comparar contra um
  // externalReference não-UUID (cobrança criada direto no painel do Asaas, ou de
  // outra integração na mesma conta) fazia o Postgres lançar "invalid input syntax
  // for type uuid" e a REQUISIÇÃO INTEIRA do webhook virava 500 — e o Asaas, que
  // reentrega em 5xx (at-least-once), ficava retentando para sempre um evento que
  // nunca é nosso. Com o guard, um ref não-UUID cai no "não é nosso" (200 limpo),
  // sem storm de retentativa.
  if (p.externalReference && UUID_RE.test(p.externalReference)) {
    const [byRef] = await db
      .select({ id: payments.id, status: payments.status, amountCents: payments.amountCents, appointmentId: payments.appointmentId, patientId: payments.patientId, clinicId: payments.clinicId })
      .from(payments)
      .where(and(eq(payments.companyId, companyId), eq(payments.id, p.externalReference)))
      .limit(1);
    if (byRef) return byRef;
  }
  return null;
}

const OPEN_STATUSES = ["pending", "sent", "awaiting", "partially_paid", "failed"] as const;
const OPEN = new Set<string>(OPEN_STATUSES);
// Status a partir dos quais um estorno pode ser confirmado (origem da virada
// atômica de PAYMENT_REFUNDED, espelho do OPEN_STATUSES para PAYMENT_RECEIVED).
const REFUNDABLE_STATUSES = ["paid", "partially_refunded"] as const;
// Estados a partir dos quais um chargeback pode ser aberto: dinheiro já capturado
// (o titular do cartão contesta uma cobrança recebida). Espelho atômico dos demais.
const DISPUTABLE_STATUSES = ["paid", "partially_paid", "partially_refunded"] as const;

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
    const byCharge: { id: string; clinicId: string; settlementId: string | null }[] = [];
    for (const cid of chargeIds) {
      const [row] = await db
        .select({ id: payments.id, clinicId: payments.clinicId, settlementId: payments.settlementId })
        .from(payments)
        .where(and(eq(payments.companyId, company.companyId), eq(payments.asaasChargeId, cid), eq(payments.status, "paid")))
        .limit(1);
      if (row) byCharge.push(row);
    }
    const clinicId = byCharge[0]?.clinicId;
    if (!clinicId) return { handled: true, action: "transfer-empty" };
    // Idempotência: o webhook do Asaas é at-least-once (reentrega em timeout/5xx).
    // Se as cobranças deste lote já têm um repasse vinculado, esta é uma
    // reentrega do mesmo TRANSFER — não cria um segundo settlement (que dobraria
    // o total conciliado nos relatórios) nem repontua. Os eventos de status de
    // pagamento (CONFIRMED/REFUNDED) já são idempotentes por status; só o repasse
    // não era.
    const already = byCharge.find((r) => r.settlementId);
    if (already) return { handled: true, action: "transfer-duplicate", settlementId: already.settlementId! };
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
    // A checagem de "already" acima blinda só a reentrega SEQUENCIAL; numa
    // reentrega CONCORRENTE do mesmo TRANSFER os dois leem settlementId nulo e
    // cada um insere um settlement — dobrando o total conciliado nos relatórios.
    // Espelho do INC280/INC290: a vinculação vira um claim atômico — só reivindica
    // as cobranças pagas AINDA sem repasse; se nenhuma linha voltar, outra entrega
    // concorrente já vinculou o lote, então este settlement é desfeito.
    const claimed = await db
      .update(payments)
      .set({ settlementId: settlement.id })
      .where(and(eq(payments.companyId, company.companyId), inArray(payments.id, byCharge.map((r) => r.id)), isNull(payments.settlementId)))
      .returning({ id: payments.id });
    if (claimed.length === 0) {
      await db.delete(settlements).where(eq(settlements.id, settlement.id));
      const [winner] = await db.select({ settlementId: payments.settlementId }).from(payments).where(eq(payments.id, byCharge[0].id)).limit(1);
      return { handled: true, action: "transfer-duplicate", settlementId: winner?.settlementId ?? undefined };
    }
    return { handled: true, action: "transfer", settlementId: settlement.id, reconciled: claimed.length } as AsaasEventResult;
  }

  const p = payload.payment ?? {};
  const charge = await findPayment(company.companyId, p);
  if (!charge) return { handled: false };

  switch (event) {
    case "PAYMENT_RECEIVED":
    case "PAYMENT_CONFIRMED": {
      if (!OPEN.has(charge.status)) return { handled: true, action: "ignored", paymentId: charge.id };
      // A idempotência por status (comentário acima) protege só a REENTREGA
      // sequencial — numa reentrega concorrente (ou num markPaid manual que corre
      // junto com o webhook) os dois leem status aberto e ambos disparam o Purchase
      // da CAPI (conversão contada em dobro). A transição OPEN→paid vira atômica:
      // o UPDATE é condicionado ao status aberto e só quem de fato virou (RETURNING
      // com linha) segue para os efeitos colaterais; o perdedor sai como ignored.
      const flipped = await db
        .update(payments)
        .set({ status: "paid", paidAt: new Date(), amountPaidCents: charge.amountCents, statusReason: "Confirmado pelo webhook do Asaas" })
        .where(and(eq(payments.id, charge.id), inArray(payments.status, OPEN_STATUSES)))
        .returning({ id: payments.id });
      if (flipped.length === 0) return { handled: true, action: "ignored", paymentId: charge.id };
      // Fonte da verdade: só o webhook confirma a consulta pendente de pagamento.
      // RETURNING para saber se a virada venceu e se era reserva ONLINE: o Schedule
      // da CAPI foi adiado no publicBook para este momento (ver abaixo).
      let onlineApptForSchedule: { id: string; patientId: string | null } | null = null;
      // Resultado VERDADEIRO da virada da consulta (p/ auditoria honesta e para
      // detectar pagamento órfão): "confirmed" só quando ESTE webhook virou a
      // consulta retida; "released" quando havia consulta vinculada mas ela já não
      // estava retida (reserva liberada/expirada antes do pagamento — o cenário de
      // falha nº1 do cliente: pagamento tardio após a janela); "already" quando já
      // estava confirmada por outro caminho (confirmação manual de gestão); "none"
      // quando a cobrança não tem consulta vinculada (cobrança avulsa).
      let apptOutcome: "confirmed" | "released" | "already" | "none" = charge.appointmentId ? "released" : "none";
      if (charge.appointmentId) {
        const apptFlip = await db
          .update(appointments)
          .set({ status: "confirmed" })
          .where(and(eq(appointments.id, charge.appointmentId), eq(appointments.companyId, company.companyId), eq(appointments.status, "pending_payment")))
          .returning({ id: appointments.id, patientId: appointments.patientId, bookedOnline: appointments.bookedOnline });
        if (apptFlip[0]) {
          apptOutcome = "confirmed";
          if (apptFlip[0].bookedOnline) onlineApptForSchedule = { id: apptFlip[0].id, patientId: apptFlip[0].patientId };
        } else {
          // Não virou: a consulta não estava mais retida. Lê o estado atual para
          // distinguir "já confirmada" (benigno) de "liberada/cancelada" (órfã).
          const [cur] = await db
            .select({ status: appointments.status })
            .from(appointments)
            .where(and(eq(appointments.id, charge.appointmentId), eq(appointments.companyId, company.companyId)))
            .limit(1);
          apptOutcome = cur && (cur.status === "confirmed" || cur.status === "done") ? "already" : "released";
        }
      }
      // Fase 7 §1.5: conversão Schedule da reserva ONLINE pré-paga. O publicBook ADIA
      // o Schedule enquanto a consulta está retida (pending_payment) para não inflar a
      // conversão com reserva não paga; dispara agora, na confirmação pelo pagamento.
      // Só para reserva online e só quando a virada de status venceu (a criação manual
      // já dispara o Schedule no ato) — mantém o funil Lead->Schedule->Purchase íntegro.
      if (onlineApptForSchedule) {
        await enqueueCapiEvent(company.companyId, { eventName: "Schedule", patientId: onlineApptForSchedule.patientId, sourceType: "appointment", sourceId: onlineApptForSchedule.id });
      }
      // Fase 7 §1.5: conversão Purchase para a Meta CAPI (respeita consentimento).
      await enqueueCapiEvent(company.companyId, { eventName: "Purchase", patientId: charge.patientId, valueCents: charge.amountCents, sourceType: "payment", sourceId: charge.id });
      const paidNote =
        apptOutcome === "confirmed" ? "Consulta vinculada confirmada automaticamente."
        : apptOutcome === "already" ? "A consulta vinculada já estava confirmada."
        : apptOutcome === "released" ? "Pagamento recebido, mas a reserva do horário já havia sido liberada: nenhuma consulta foi confirmada. Concilie (reagendar ou estornar)."
        : null;
      await sysEvent(company.companyId, charge.id, "paid", "Pagamento confirmado (webhook Asaas)", paidNote, charge.amountCents);
      // Trilha de auditoria: a confirmação automática também é registrada (ator de
      // sistema, sem usuário), para o pagamento confirmado pelo webhook ficar na
      // auditoria como qualquer ação manual — exigência do portão da Fase 8 §4.
      // O detalhe reflete o resultado VERDADEIRO: antes dizia sempre "e confirmou a
      // consulta vinculada" sempre que havia appointmentId, mesmo quando a consulta
      // já não estava retida (reserva expirada) e nada foi confirmado — auditoria
      // falsa (§42/§52). Agora cada desfecho tem seu texto.
      const auditDetail =
        apptOutcome === "confirmed" ? `Webhook do Asaas confirmou ${brl(charge.amountCents)} e confirmou a consulta vinculada.`
        : apptOutcome === "already" ? `Webhook do Asaas confirmou ${brl(charge.amountCents)}; a consulta vinculada já estava confirmada.`
        : apptOutcome === "released" ? `Webhook do Asaas confirmou ${brl(charge.amountCents)}, mas a reserva do horário já havia sido liberada antes do pagamento: nenhuma consulta foi confirmada (conciliar/estornar).`
        : `Webhook do Asaas confirmou ${brl(charge.amountCents)}.`;
      await logAudit({ id: null, name: "Webhook Asaas", companyId: company.companyId }, { action: "payment.paid_webhook", targetType: "payment", targetId: charge.id, detail: auditDetail });
      // Aviso "payment_received": leque por capability (finance.view) para a equipe
      // financeira, só na virada vencedora (um aviso por confirmação). dedupeKey
      // por pagamento garante idempotência sob reentrega.
      await emitNotificationByCap({
        companyId: company.companyId,
        clinicId: charge.clinicId,
        event: "payment_received",
        title: "Pagamento recebido",
        body: `${brl(charge.amountCents)} confirmado pelo Asaas.`,
        href: "/financeiro",
        entityType: "payment",
        entityId: charge.id,
        dedupeKey: `payment_received:${charge.id}`,
      });
      // Pagamento órfão: entrou dinheiro para um horário que já havia sido liberado
      // (reserva expirada antes do pagamento tardio). Não ressuscitamos a consulta
      // (evita duplo-agendamento), mas o financeiro PRECISA ver — senão o paciente
      // pagou e não há consulta, nem aviso. Torna o caso visível e acionável.
      if (apptOutcome === "released") {
        await emitNotificationByCap({
          companyId: company.companyId,
          clinicId: charge.clinicId,
          event: "payment_received",
          title: "Pagamento sem consulta ativa",
          body: `${brl(charge.amountCents)} recebido, mas a reserva do horário já havia sido liberada. Concilie: reagendar o paciente ou estornar.`,
          href: "/financeiro",
          entityType: "payment",
          entityId: charge.id,
          dedupeKey: `payment_orphaned:${charge.id}`,
        });
      }
      return { handled: true, action: apptOutcome === "released" ? "paid-orphaned" : "paid", paymentId: charge.id };
    }
    case "PAYMENT_REFUNDED": {
      if (charge.status !== "paid" && charge.status !== "partially_refunded") return { handled: true, action: "ignored", paymentId: charge.id };
      // O Asaas manda o status ATUAL da cobrança no payload: "REFUNDED" (total) ou
      // "PARTIALLY_REFUNDED" (parcial). Estornar pela API do app (refundCharge)
      // DISPARA este webhook de volta como eco — então tratar todo REFUNDED como
      // total (status "refunded" + amountRefundedCents = valor cheio) CORROMPIA um
      // estorno parcial do próprio app: o refundCharge gravava 3000/10000 parcial e
      // o eco do webhook sobrescrevia para 10000/total. Só o status do provedor
      // decide. Ausência de status (payload antigo) assume total = comportamento
      // anterior (sem regressão).
      const asaasPartial = String(p.status ?? "").toUpperCase() === "PARTIALLY_REFUNDED";
      if (asaasPartial) {
        // Estorno PARCIAL confirmado pelo provedor. O valor exato do delta não vem
        // no payload modelado (só em refunds[], não mapeado) e o caminho manual já
        // registra o valor cumulativo real — então NÃO sobrescrevemos
        // amountRefundedCents (não inventamos um valor nem apagamos o parcial já
        // gravado); só garantimos o status "partially_refunded". Se já estava
        // parcial (eco do próprio refundCharge), é no-op idempotente.
        if (charge.status === "partially_refunded") return { handled: true, action: "ignored", paymentId: charge.id };
        const flippedPartial = await db
          .update(payments)
          .set({ status: "partially_refunded", refundedAt: new Date(), statusReason: "Estorno parcial confirmado pelo webhook do Asaas" })
          .where(and(eq(payments.id, charge.id), eq(payments.status, "paid")))
          .returning({ id: payments.id });
        if (flippedPartial.length === 0) return { handled: true, action: "ignored", paymentId: charge.id };
        await sysEvent(company.companyId, charge.id, "partial_refunded", "Estorno parcial confirmado (webhook Asaas)", "Valor do estorno parcial disponível no painel do provedor.", null);
        await logAudit({ id: null, name: "Webhook Asaas", companyId: company.companyId }, { action: "payment.refunded_webhook", targetType: "payment", targetId: charge.id, detail: "Webhook do Asaas confirmou um estorno parcial." });
        await emitNotificationByCap({
          companyId: company.companyId,
          clinicId: charge.clinicId,
          event: "payment_refunded",
          title: "Estorno parcial confirmado",
          body: `Estorno parcial de ${brl(charge.amountCents)} confirmado pelo Asaas.`,
          href: "/financeiro",
          entityType: "payment",
          entityId: charge.id,
          dedupeKey: `payment_refunded:${charge.id}:partial`,
        });
        return { handled: true, action: "partially_refunded", paymentId: charge.id };
      }
      // Estorno TOTAL. A checagem de status acima blinda só a reentrega SEQUENCIAL;
      // numa reentrega concorrente (webhook at-least-once) ou num refundCharge
      // manual correndo junto, os dois leem estornável e ambos inserem o evento +
      // auditoria (linha do tempo duplicada). Espelho do PAYMENT_RECEIVED (INC280):
      // a virada é atômica — UPDATE condicionado ao status estornável, e só quem de
      // fato mudou (RETURNING com linha) registra os efeitos; o perdedor sai ignored.
      const flipped = await db
        .update(payments)
        .set({ status: "refunded", refundedAt: new Date(), amountRefundedCents: charge.amountCents, statusReason: "Estorno confirmado pelo webhook do Asaas" })
        .where(and(eq(payments.id, charge.id), inArray(payments.status, REFUNDABLE_STATUSES)))
        .returning({ id: payments.id });
      if (flipped.length === 0) return { handled: true, action: "ignored", paymentId: charge.id };
      await sysEvent(company.companyId, charge.id, "refunded", "Estorno confirmado (webhook Asaas)", null, charge.amountCents);
      await logAudit({ id: null, name: "Webhook Asaas", companyId: company.companyId }, { action: "payment.refunded_webhook", targetType: "payment", targetId: charge.id, detail: `Webhook do Asaas confirmou o estorno de ${brl(charge.amountCents)}.` });
      // §13 evento de pagamento: estorno confirmado (inclusive feito direto no painel
      // do Asaas, que de outra forma só apareceria na linha do tempo da cobrança).
      // Leque para finance.view, deduplicado por cobrança (a virada atômica acima já
      // barra a reentrega sequencial; a dedupeKey blinda a concorrente). Nunca lança.
      await emitNotificationByCap({
        companyId: company.companyId,
        clinicId: charge.clinicId,
        event: "payment_refunded",
        title: "Estorno confirmado",
        body: `Estorno de ${brl(charge.amountCents)} confirmado pelo Asaas.`,
        href: "/financeiro",
        entityType: "payment",
        entityId: charge.id,
        dedupeKey: `payment_refunded:${charge.id}:total`,
      });
      return { handled: true, action: "refunded", paymentId: charge.id };
    }
    case "PAYMENT_OVERDUE": {
      if (!OPEN.has(charge.status)) return { handled: true, action: "ignored", paymentId: charge.id };
      // Idempotência: PAYMENT_OVERDUE não muda o status da cobrança (ela segue em
      // aberto), então — diferente de CONFIRMED/REFUNDED, que se autoprotegem pela
      // virada de status — uma reentrega (webhook at-least-once) inseriria um 2o
      // evento "Cobrança vencida" na linha do tempo do pagamento. Registra o
      // vencimento uma única vez por cobrança.
      const [priorOverdue] = await db
        .select({ id: paymentEvents.id })
        .from(paymentEvents)
        .where(and(eq(paymentEvents.companyId, company.companyId), eq(paymentEvents.paymentId, charge.id), eq(paymentEvents.type, "overdue")))
        .limit(1);
      if (priorOverdue) return { handled: true, action: "ignored", paymentId: charge.id };
      await sysEvent(company.companyId, charge.id, "overdue", "Cobrança vencida (webhook Asaas)", "Pagamento não recebido até o vencimento.", null);
      // §13 avisos de eventos de pagamento à equipe: uma cobrança que vence sem
      // pagamento é um evento financeiro que o time precisa ver (recuperar o
      // paciente ou conciliar), não só uma linha na linha do tempo da cobrança.
      // Espelha o payment_received: leque para quem tem finance.view, deduplicado
      // por cobrança (o 2o webhook já saiu em "ignored" acima, mas a dedupeKey
      // blinda também uma reentrega concorrente). Nunca lança.
      await emitNotificationByCap({
        companyId: company.companyId,
        clinicId: charge.clinicId,
        event: "payment_overdue",
        title: "Cobrança vencida",
        body: `${brl(charge.amountCents)} não foi pago até o vencimento.`,
        href: "/financeiro",
        entityType: "payment",
        entityId: charge.id,
        dedupeKey: `payment_overdue:${charge.id}`,
      });
      return { handled: true, action: "overdue", paymentId: charge.id };
    }
    case "PAYMENT_CHARGEBACK_REQUESTED":
    case "PAYMENT_CHARGEBACK_DISPUTE": {
      // Contestação (chargeback): o adquirente pode reter os valores já recebidos.
      // Crítico para o dono (evento "dispute" é critical:owner), mas antes deste
      // caso o webhook caía no default e o chargeback sumia — o pagamento nunca ia
      // a in_dispute, disputedAt ficava nulo e ninguém era avisado. A virada é
      // atômica (espelho do refund): condicionada a um estado contestável e idem-
      // potente — uma reentrega (ou o 2o evento de disputa) encontra in_dispute e
      // sai ignored, sem duplicar a linha do tempo nem o aviso.
      if (charge.status === "in_dispute") return { handled: true, action: "ignored", paymentId: charge.id };
      const flipped = await db
        .update(payments)
        .set({ status: "in_dispute", disputedAt: new Date(), statusReason: "Contestação (chargeback) aberta via webhook do Asaas" })
        .where(and(eq(payments.id, charge.id), inArray(payments.status, DISPUTABLE_STATUSES)))
        .returning({ id: payments.id });
      if (flipped.length === 0) return { handled: true, action: "ignored", paymentId: charge.id };
      await sysEvent(company.companyId, charge.id, "disputed", "Contestação aberta (chargeback)", "O titular do cartão contestou a cobrança; os valores podem ser retidos pelo adquirente.", charge.amountCents);
      await logAudit({ id: null, name: "Webhook Asaas", companyId: company.companyId }, { action: "payment.chargeback_webhook", targetType: "payment", targetId: charge.id, detail: `Webhook do Asaas abriu uma contestação de ${brl(charge.amountCents)}.` });
      await emitNotificationByCap({
        companyId: company.companyId,
        clinicId: charge.clinicId,
        event: "dispute",
        title: "Contestação de pagamento",
        body: `${brl(charge.amountCents)} em contestação (chargeback). Pode ser necessário apresentar documentos ao adquirente.`,
        href: "/financeiro",
        entityType: "payment",
        entityId: charge.id,
        dedupeKey: `dispute:${charge.id}`,
      });
      return { handled: true, action: "disputed", paymentId: charge.id };
    }
    default:
      return { handled: false };
  }
}
