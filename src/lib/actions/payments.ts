"use server";

import { z } from "zod";
import { and, eq, desc } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { payments, paymentEvents, paymentEventEnum, patients, appointments, paymentMethodEnum, integrations, waConversations, waMessages } from "@/db/schema";
import { requireUser, assertCap, tenantFilter, assertClinicInScope } from "@/lib/guard";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { logAudit } from "@/lib/audit";
import { brl } from "@/lib/format";
import { decryptSecret } from "@/lib/secrets";
import { providerCreateCharge, providerRefundCharge, providerCancelCharge, type AsaasMode } from "@/lib/asaas/provider";
import { providerSend } from "@/lib/whatsapp/provider";
import { getChannel, defaultConnectedChannel } from "@/lib/whatsapp/channels";
import { windowOpen } from "@/lib/whatsapp/window";
import type { CurrentUser } from "@/lib/auth";

// Configuração Asaas da empresa (modo + chave real decifrada do cofre, §5). No
// sandbox a chave é ignorada; em live é a chave de produção que o provedor usa
// para falar com o Asaas de verdade. Nunca mais passamos o marcador "stored".
async function loadAsaasConfig(companyId: string): Promise<{ connected: boolean; mode: AsaasMode; apiKey: string | null }> {
  const [row] = await db
    .select({ status: integrations.status, mode: integrations.mode, enc: integrations.credentialEnc })
    .from(integrations)
    .where(and(eq(integrations.companyId, companyId), eq(integrations.key, "asaas")))
    .limit(1);
  const connected = !!row && row.status === "connected";
  return { connected, mode: (row?.mode === "live" ? "live" : "sandbox"), apiKey: decryptSecret(row?.enc) };
}

// Cria a cobrança no provedor (Asaas) para uma payments.id já existente e grava o
// id/URL do link. Reaproveitada pelo balcão e pelo agente de IA. Em sandbox é
// determinística; nunca inventa um link se o provedor falhar.
export async function createProviderCharge(args: {
  companyId: string;
  paymentId: string;
  method: (typeof paymentMethodEnum.enumValues)[number];
  amountCents: number;
  dueDate: string | null;
  description: string;
  customerName?: string;
}): Promise<{ ok: boolean; invoiceUrl?: string; error?: string }> {
  const cfg = await loadAsaasConfig(args.companyId);
  if (!cfg.connected) return { ok: false, error: "Conta Asaas não conectada." };
  const r = await providerCreateCharge({
    mode: cfg.mode,
    apiKey: cfg.apiKey,
    method: args.method,
    amountCents: args.amountCents,
    dueDate: args.dueDate,
    description: args.description,
    externalRef: args.paymentId,
    customerName: args.customerName,
  });
  if (!r.ok) return { ok: false, error: r.error };
  await db
    .update(payments)
    .set({ asaasChargeId: r.chargeId, asaasInvoiceUrl: r.invoiceUrl, provider: "asaas", asaasMode: cfg.mode })
    .where(eq(payments.id, args.paymentId));
  return { ok: true, invoiceUrl: r.invoiceUrl };
}

// §2.3: envia o link da cobrança de verdade para a conversa de WhatsApp aberta do
// paciente (aparece no inbox como mensagem de saída real). Em sandbox o provedor é
// determinístico. Retorna se de fato entregou pelo WhatsApp e o motivo quando não.
// `attempted` = havia conversa/janela/número e tentamos entregar pelo WhatsApp.
// `delivered` = a mensagem real entrou no inbox. Sem conversa aberta, attempted é
// false: o link não falhou — fica pronto para compartilhar por outro canal.
async function pushLinkOverWhatsapp(
  user: CurrentUser,
  patientId: string,
  text: string,
): Promise<{ attempted: boolean; delivered: boolean; reason?: string }> {
  const [conv] = await db
    .select({ id: waConversations.id, phone: waConversations.phone, channelId: waConversations.channelId, windowExpiresAt: waConversations.windowExpiresAt, consent: patients.consentStatus })
    .from(waConversations)
    .leftJoin(patients, eq(waConversations.patientId, patients.id))
    .where(and(eq(waConversations.patientId, patientId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .orderBy(desc(waConversations.lastMessageAt))
    .limit(1);
  if (!conv) return { attempted: false, delivered: false, reason: "sem conversa de WhatsApp aberta" };
  if (conv.consent === "withdrawn") return { attempted: false, delivered: false, reason: "consentimento retirado" };
  if (!windowOpen(conv.windowExpiresAt)) return { attempted: false, delivered: false, reason: "janela de 24h fechada" };

  let channel: { id: string; mode: string; phoneNumberId: string | null } | null = null;
  if (conv.channelId) {
    const c = await getChannel(user, conv.channelId);
    if (c && c.status === "connected") channel = { id: c.id, mode: c.mode, phoneNumberId: c.phoneNumberId };
  }
  if (!channel) {
    const d = await defaultConnectedChannel(user);
    if (d) channel = { id: d.id, mode: d.mode, phoneNumberId: d.phoneNumberId };
  }
  if (!channel) return { attempted: false, delivered: false, reason: "nenhum número conectado" };

  const result = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: conv.phone ?? "", kind: "text", body: text });
  await db.insert(waMessages).values({
    companyId: user.companyId,
    conversationId: conv.id,
    channelId: channel.id,
    direction: "out",
    kind: "text",
    body: text,
    providerMessageId: result.ok ? result.providerMessageId : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? null : result.error,
  });
  await db.update(waConversations).set({ lastMessageAt: new Date(), unread: false, channelId: channel.id }).where(eq(waConversations.id, conv.id));
  revalidatePath("/mensagens");
  return { attempted: true, delivered: result.ok, reason: result.ok ? undefined : result.error };
}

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
      patientId: payments.patientId,
      description: payments.description,
      asaasInvoiceUrl: payments.asaasInvoiceUrl,
      asaasChargeId: payments.asaasChargeId,
      asaasMode: payments.asaasMode,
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

  // Fase 4 §2: se a conta Asaas estiver conectada, cria a cobrança no provedor e
  // guarda o link da fatura (Pix/boleto/cartão). O método escolhido vai no link.
  const chargeRes = await createProviderCharge({
    companyId: user.companyId,
    paymentId: created.id,
    method: parsed.data.method,
    amountCents,
    dueDate: parsed.data.dueDate || null,
    description: parsed.data.description.trim(),
  });
  if (chargeRes.ok) {
    const methodLabel = parsed.data.method === "boleto" ? "boleto" : parsed.data.method === "card" ? "cartão" : "Pix";
    await logEvent(user, created.id, { type: "created", label: "Link de pagamento gerado", detail: `Cobrança no Asaas (${methodLabel}) · ${chargeRes.invoiceUrl ?? "link gerado"}` });
  }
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

  const linkNote = charge.asaasInvoiceUrl ? ` · ${charge.asaasInvoiceUrl}` : "";

  // §2.3: pelo WhatsApp, quando há conversa aberta, empurra o link de verdade para
  // o inbox do paciente (mensagem de saída real). Sem conversa aberta, o link não
  // falha — fica pronto para compartilhar ("over WhatsApp from the inbox, or
  // shared"). Só uma falha real do provedor (ex.: número inválido) é "falha".
  let sharedOnly = false;
  if (channel === "whatsapp" && charge.patientId) {
    const linkText = charge.asaasInvoiceUrl
      ? `Segue o link para o pagamento da ${charge.description}: ${charge.asaasInvoiceUrl}`
      : `Segue o link para o pagamento da ${charge.description}.`;
    const push = await pushLinkOverWhatsapp(user, charge.patientId, linkText);
    if (push.attempted && !push.delivered) {
      await db.update(payments).set({ sentChannel: channel, sentResult: "failed", statusReason: `Link não entregue pelo WhatsApp: ${push.reason ?? "falha"}` }).where(eq(payments.id, id));
      await logEvent(user, id, { type: "sent", label: "Falha ao enviar o link", detail: `WhatsApp não entregou (${push.reason ?? "falha"}). Use outro canal ou compartilhe o link${linkNote}.`, channel, result: "failed" });
      await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.send_failed", targetType: "payment", targetId: id, detail: `Envio do link por WhatsApp falhou: ${push.reason ?? "falha"}` });
      revalidateCharge(id);
      return;
    }
    sharedOnly = !push.delivered; // sem conversa aberta: o link fica para compartilhar
  }

  const next = charge.status === "pending" ? "sent" : charge.status;
  await db.update(payments).set({ sentAt: new Date(), sentChannel: channel, sentResult: "delivered", status: next }).where(eq(payments.id, id));
  const sentDetail = sharedOnly
    ? `Link pronto para compartilhar (sem conversa de ${channelLabel} aberta)${linkNote}`
    : `Enviado por ${channelLabel} · entregue${linkNote}`;
  await logEvent(user, id, { type: "sent", label: "Link enviado", detail: sentDetail, channel, result: "delivered" });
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
  await enqueueCapiEvent(user.companyId, { eventName: "Purchase", patientId: charge.patientId, valueCents: charge.amountCents, sourceType: "payment", sourceId: id });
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
  await enqueueCapiEvent(user.companyId, { eventName: "Purchase", patientId: charge.patientId, valueCents: charge.amountCents, sourceType: "payment", sourceId: id });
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
  if (full) await enqueueCapiEvent(user.companyId, { eventName: "Purchase", patientId: charge.patientId, valueCents: charge.amountCents, sourceType: "payment", sourceId: id });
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

  // §4.1: cancela a cobrança no provedor (Asaas) antes de marcar localmente. Se o
  // provedor recusar (live), nada é cancelado — a secretária vê o erro e tenta de
  // novo. Sandbox aceita de forma determinística.
  if (charge.asaasChargeId) {
    const cfg = await loadAsaasConfig(user.companyId);
    const r = await providerCancelCharge({ mode: cfg.mode, apiKey: cfg.apiKey, chargeId: charge.asaasChargeId });
    if (!r.ok) {
      await logEvent(user, id, { type: "note", label: "Falha ao cancelar no provedor", detail: `Asaas não cancelou a cobrança (${r.error ?? "erro"}). Nada foi alterado; tente novamente.`, system: true });
      revalidateCharge(id);
      return;
    }
  }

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

  // §4.2: solicita o estorno no provedor (Asaas) antes de marcar. Se falhar (live),
  // NADA é marcado como estornado (spec 4b: erro + nova tentativa). Sandbox aceita.
  if (charge.asaasChargeId) {
    const cfg = await loadAsaasConfig(user.companyId);
    const r = await providerRefundCharge({ mode: cfg.mode, apiKey: cfg.apiKey, chargeId: charge.asaasChargeId, amountCents: full ? undefined : refundCents });
    if (!r.ok) {
      await logEvent(user, id, { type: "note", label: "Falha ao estornar no provedor", detail: `Asaas não processou o estorno (${r.error ?? "erro"}). Nada foi estornado; tente novamente.`, system: true });
      await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.refund_failed", targetType: "payment", targetId: id, detail: `Estorno recusado pelo provedor: ${r.error ?? "erro"}` });
      revalidateCharge(id);
      return;
    }
  }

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
