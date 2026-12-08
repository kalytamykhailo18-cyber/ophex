"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { payments, paymentEvents, paymentEventEnum, patients, appointments, paymentMethodEnum } from "@/db/schema";
import { requireUser, assertCap, tenantFilter, assertClinicInScope } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { brl } from "@/lib/format";
import type { CurrentUser } from "@/lib/auth";

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
// Estados "em aberto": a cobrança ainda pode receber ações do ciclo (enviar,
// pagar, falhar, expirar, cancelar). Estados finais (paid/canceled/refunded/
// expired/in_dispute) saem deste conjunto.
const OPEN = new Set(["pending", "sent", "awaiting", "partially_paid", "failed"]);

// Motivos específicos de recusa de cartão (spec 9.4 "card declined"): nunca uma
// falha genérica — sempre a razão e a próxima ação.
const DECLINE_REASONS: Record<string, string> = {
  declined_by_issuer: "Recusado pelo emissor",
  insufficient_funds: "Saldo/limite insuficiente",
  incorrect_data: "Dados do cartão incorretos",
  expired_card: "Cartão expirado",
};

// Carrega uma cobrança no escopo do usuário (ou null).
async function loadCharge(user: CurrentUser, id: string) {
  const rows = await db
    .select({
      id: payments.id,
      status: payments.status,
      amountCents: payments.amountCents,
      amountPaidCents: payments.amountPaidCents,
      amountRefundedCents: payments.amountRefundedCents,
      appointmentId: payments.appointmentId,
    })
    .from(payments)
    .where(and(eq(payments.id, id), tenantFilter(user, payments.companyId, payments.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

type EventInput = {
  type: (typeof paymentEventEnum.enumValues)[number];
  label: string;
  detail?: string | null;
  amountCents?: number | null;
  channel?: string | null;
  result?: string | null;
  system?: boolean; // gatilho do provedor/webhook: sem ator humano
};
// Grava um evento imutável na linha do tempo da cobrança (spec 9.1 who/what).
async function logEvent(user: CurrentUser, paymentId: string, e: EventInput) {
  await db.insert(paymentEvents).values({
    companyId: user.companyId,
    paymentId,
    type: e.type,
    label: e.label,
    detail: e.detail ?? null,
    amountCents: e.amountCents ?? null,
    channel: e.channel ?? null,
    result: e.result ?? null,
    actorId: e.system ? null : user.id,
    actorName: e.system ? null : user.name,
  });
}

// A consulta vinculada confirma quando a cobrança é paga — o webhook pago do
// Asaas é a fonte da verdade (spec 9.4); o clique manual é um recebimento
// auditado equivalente. Nunca confirma de forma otimista sem pagamento.
async function confirmLinkedAppointment(user: CurrentUser, appointmentId: string | null) {
  if (!appointmentId) return;
  await db
    .update(appointments)
    .set({ status: "confirmed" })
    .where(and(eq(appointments.id, appointmentId), eq(appointments.status, "pending_payment"), tenantFilter(user, appointments.companyId, appointments.clinicId)));
  revalidatePath("/agenda");
  revalidatePath("/dashboard");
}

function revalidateCharge(id: string) {
  revalidatePath("/financeiro");
  revalidatePath(`/financeiro/${id}`);
}

const schema = z.object({
  patientId: z.string().uuid(),
  description: z.string().min(2, "Descreva a cobrança."),
  amount: z.string().min(1, "Informe o valor."),
  method: z.enum(paymentMethodEnum.enumValues),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("")),
});

export type PaymentState = { error?: string; ok?: boolean } | undefined;

function parseAmountCents(raw: string): number {
  return Math.round(parseFloat(String(raw).replace(/\./g, "").replace(",", ".")) * 100);
}

export async function createPayment(_prev: PaymentState, formData: FormData): Promise<PaymentState> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const parsed = schema.safeParse({
    patientId: formData.get("patientId"),
    description: formData.get("description"),
    amount: formData.get("amount"),
    method: formData.get("method"),
    dueDate: formData.get("dueDate") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const amountCents = Math.round(parseFloat(parsed.data.amount.replace(",", ".")) * 100);
  if (!Number.isFinite(amountCents) || amountCents <= 0) return { error: "Valor inválido." };

  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = rows[0];
  if (!patient || !assertClinicInScope(user, patient.clinicId)) {
    return { error: "Paciente fora do seu acesso." };
  }

  const [created] = await db
    .insert(payments)
    .values({
      companyId: user.companyId,
      clinicId: patient.clinicId,
      patientId: patient.id,
      description: parsed.data.description.trim(),
      amountCents,
      method: parsed.data.method,
      status: "pending",
      dueDate: parsed.data.dueDate ? parsed.data.dueDate : null,
    })
    .returning({ id: payments.id });

  await logEvent(user, created.id, { type: "created", label: "Cobrança criada", detail: `${brl(amountCents)} · ${parsed.data.description.trim()}`, amountCents });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "payment.create", targetType: "payment", targetId: created.id, detail: `Criou uma cobrança de ${brl(amountCents)}` },
  );
  revalidatePath("/financeiro");
  return { ok: true };
}

// Enviar o link de cobrança por um canal, com resultado de entrega visível
// (spec 9.4 "Link sent"). O envio real via Asaas é da Fase 4; aqui a entrega é
// simulada e honestamente rotulada, inclusive a falha (nunca um falso "enviado").
export async function sendChargeLink(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  const channel = String(formData.get("channel") ?? "whatsapp") === "email" ? "email" : "whatsapp";
  const channelLabel = channel === "email" ? "E-mail" : "WhatsApp";
  // Simula o resultado: falha só quando pedido explicitamente (para demonstrar o
  // tratamento de erro do 9.4); caso contrário, entregue.
  const forceFail = String(formData.get("simulate") ?? "") === "fail";

  if (forceFail) {
    await db.update(payments).set({ sentChannel: channel, sentResult: "failed", statusReason: "Falha de entrega do link" }).where(eq(payments.id, id));
    await logEvent(user, id, { type: "sent", label: "Falha ao enviar o link", detail: `Entrega por ${channelLabel} falhou (número inválido ou fora da janela). Corrija o contato ou use outro canal.`, channel, result: "failed" });
    await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.send_failed", targetType: "payment", targetId: id, detail: `Envio do link por ${channelLabel} falhou` });
    revalidateCharge(id);
    return;
  }

  const next = charge.status === "pending" ? "sent" : charge.status;
  await db.update(payments).set({ sentAt: new Date(), sentChannel: channel, sentResult: "delivered", status: next }).where(eq(payments.id, id));
  await logEvent(user, id, { type: "sent", label: "Link enviado", detail: `Enviado por ${channelLabel} · entregue`, channel, result: "delivered" });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.send", targetType: "payment", targetId: id, detail: `Enviou o link por ${channelLabel}` });
  revalidateCharge(id);
}

// Paciente abriu o link (spec 9.4 "Link viewed"). Ajuda o balcão a saber que o
// paciente viu. Aqui é um gatilho simulado; na Fase 4 vem do provedor.
export async function markViewed(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  await db.update(payments).set({ viewedAt: new Date() }).where(eq(payments.id, id));
  await logEvent(user, id, { type: "viewed", label: "Link visualizado pelo paciente", system: true });
  revalidateCharge(id);
}

// Recebimento manual (spec 9.1): marca como paga e confirma a consulta vinculada.
export async function markPaid(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  const reason = String(formData.get("reason") ?? "").trim() || "Recebimento manual";

  await db.update(payments).set({ status: "paid", paidAt: new Date(), amountPaidCents: charge.amountCents, statusReason: reason }).where(eq(payments.id, id));
  await confirmLinkedAppointment(user, charge.appointmentId);
  await logEvent(user, id, { type: "paid", label: "Pagamento recebido", detail: reason, amountCents: charge.amountCents });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "payment.paid_manual", targetType: "payment", targetId: id, detail: `Registrou recebimento manual de ${brl(charge.amountCents)}. ${reason}` },
  );
  revalidateCharge(id);
}

// Webhook pago do Asaas (fonte da verdade, spec 9.4). Simulado aqui para mostrar
// o fluxo real: só o webhook confirma a consulta, nunca um clique otimista.
export async function simulatePaidWebhook(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  await db.update(payments).set({ status: "paid", paidAt: new Date(), amountPaidCents: charge.amountCents, statusReason: "Confirmado pelo webhook do Asaas" }).where(eq(payments.id, id));
  await confirmLinkedAppointment(user, charge.appointmentId);
  await logEvent(user, id, { type: "paid", label: "Pagamento confirmado (webhook Asaas)", detail: "Consulta vinculada confirmada automaticamente.", amountCents: charge.amountCents, system: true });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.paid_webhook", targetType: "payment", targetId: id, detail: `Webhook pago confirmou ${brl(charge.amountCents)}` });
  revalidateCharge(id);
}

// Pagamento parcial (spec 9.4): fica abaixo do devido; a consulta segue pendente.
export async function recordPartialPayment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  const addCents = parseAmountCents(String(formData.get("amount") ?? ""));
  if (!Number.isFinite(addCents) || addCents <= 0) return;
  const paid = charge.amountPaidCents + addCents;
  const full = paid >= charge.amountCents;
  const balance = Math.max(0, charge.amountCents - paid);
  await db
    .update(payments)
    .set({ status: full ? "paid" : "partially_paid", amountPaidCents: paid, paidAt: full ? new Date() : null, statusReason: full ? "Quitada em pagamentos parciais" : `Saldo restante ${brl(balance)}` })
    .where(eq(payments.id, id));
  if (full) await confirmLinkedAppointment(user, charge.appointmentId);
  await logEvent(user, id, {
    type: full ? "paid" : "partial_paid",
    label: full ? "Pagamento recebido" : "Pagamento parcial recebido",
    detail: full ? "Cobrança quitada." : `Recebido ${brl(addCents)} · saldo ${brl(balance)}`,
    amountCents: addCents,
  });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.partial", targetType: "payment", targetId: id, detail: `Pagamento parcial de ${brl(addCents)} (saldo ${brl(balance)})` });
  revalidateCharge(id);
}

// Cartão recusado (spec 9.4): razão específica + próxima ação, nunca falha genérica.
export async function simulateCardDeclined(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  const code = String(formData.get("reason") ?? "declined_by_issuer");
  const reasonLabel = DECLINE_REASONS[code] ?? "Recusado pelo emissor";
  await db.update(payments).set({ status: "failed", failureReason: reasonLabel, statusReason: reasonLabel }).where(eq(payments.id, id));
  await logEvent(user, id, { type: "failed", label: "Cartão recusado", detail: `${reasonLabel}. Oriente o paciente a tentar outro método; a reserva segue até expirar.`, system: true });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.failed", targetType: "payment", targetId: id, detail: `Cartão recusado: ${reasonLabel}` });
  revalidateCharge(id);
}

// Reserva/link expirado (spec 9.4): libera o horário da agenda.
export async function expireCharge(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  await db.update(payments).set({ status: "expired", expiredAt: new Date(), statusReason: "Pagamento não concluído na janela de reserva" }).where(eq(payments.id, id));
  if (charge.appointmentId) {
    await db
      .update(appointments)
      .set({ status: "canceled", canceledReason: "Reserva liberada: pagamento não concluído" })
      .where(and(eq(appointments.id, charge.appointmentId), eq(appointments.status, "pending_payment"), tenantFilter(user, appointments.companyId, appointments.clinicId)));
    revalidatePath("/agenda");
  }
  await logEvent(user, id, { type: "expired", label: "Reserva expirada", detail: "Horário liberado na agenda; pagamento não concluído na janela.", system: true });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.expired", targetType: "payment", targetId: id, detail: "Reserva expirada, horário liberado" });
  revalidateCharge(id);
}

// Cancelar uma cobrança em aberto (motivo obrigatório, auditado).
export async function cancelCharge(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id || !reason) return;
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  await db.update(payments).set({ status: "canceled", canceledAt: new Date(), statusReason: reason }).where(eq(payments.id, id));
  await logEvent(user, id, { type: "canceled", label: "Cancelada", detail: reason });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "payment.cancel", targetType: "payment", targetId: id, detail: `Cancelou uma cobrança: ${reason}` },
  );
  revalidateCharge(id);
}

// Estornar uma cobrança paga (gestão, motivo obrigatório, auditado). Total ou
// parcial; opcionalmente cancela a consulta vinculada (o usuário decide, 9.4).
export async function refundCharge(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) return; // estorno é alto risco: só gestão
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id || !reason) return;
  const charge = await loadCharge(user, id);
  if (!charge || (charge.status !== "paid" && charge.status !== "partially_refunded")) return;

  // Valor do estorno: informado (parcial) ou o restante (total).
  const alreadyRefunded = charge.amountRefundedCents;
  const refundableMax = charge.amountCents - alreadyRefunded;
  const rawAmount = String(formData.get("amount") ?? "").trim();
  const refundCents = rawAmount ? Math.min(parseAmountCents(rawAmount), refundableMax) : refundableMax;
  if (!Number.isFinite(refundCents) || refundCents <= 0) return;
  const totalRefunded = alreadyRefunded + refundCents;
  const full = totalRefunded >= charge.amountCents;

  await db
    .update(payments)
    .set({ status: full ? "refunded" : "partially_refunded", refundedAt: new Date(), amountRefundedCents: totalRefunded, statusReason: reason })
    .where(eq(payments.id, id));

  if (String(formData.get("cancelAppointment") ?? "") === "1" && charge.appointmentId) {
    await db
      .update(appointments)
      .set({ status: "canceled", canceledReason: "Estorno da cobrança" })
      .where(and(eq(appointments.id, charge.appointmentId), tenantFilter(user, appointments.companyId, appointments.clinicId)));
    revalidatePath("/agenda");
  }

  await logEvent(user, id, {
    type: full ? "refunded" : "partial_refunded",
    label: full ? "Estornada" : "Estorno parcial",
    detail: `${brl(refundCents)} · ${reason}`,
    amountCents: refundCents,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "payment.refund", targetType: "payment", targetId: id, detail: `Estornou ${brl(refundCents)}${full ? "" : " (parcial)"}: ${reason}` },
  );
  revalidateCharge(id);
}

// Disputa / chargeback (spec 9.4): alerta de alta prioridade; a consulta é
// sinalizada, não cancelada automaticamente — um humano decide.
export async function openDispute(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) return;
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge || charge.status !== "paid") return;
  const reason = String(formData.get("reason") ?? "").trim() || "Contestação aberta pelo portador";
  await db.update(payments).set({ status: "in_dispute", disputedAt: new Date(), statusReason: reason }).where(eq(payments.id, id));
  await logEvent(user, id, { type: "disputed", label: "Disputa aberta", detail: `${reason}. Consulta sinalizada; decisão é humana.`, system: true });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.dispute", targetType: "payment", targetId: id, detail: `Disputa aberta: ${reason}` });
  revalidateCharge(id);
}
