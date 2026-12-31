"use server";

import { z } from "zod";
import { and, eq, desc, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { payments, paymentEvents, paymentEventEnum, patients, appointments, paymentMethodEnum, integrations, waConversations, waMessages } from "@/db/schema";
import { requireUser, assertCap, tenantFilter, assertClinicInScope } from "@/lib/guard";
import { reopenWaitlistForAppointment } from "@/lib/waitlist";
import { removeAppointmentFromCalendar } from "@/lib/calendar/sync";
import { enqueueCapiEvent } from "@/lib/marketing/capi";
import { emitNotificationByCap } from "@/lib/notify";
import { logAudit } from "@/lib/audit";
import { brl, parseAmountCents } from "@/lib/format";
import { providerCreateCharge, providerRefundCharge, providerCancelCharge, type AsaasMode } from "@/lib/asaas/provider";
import { loadAsaasConfig } from "@/lib/asaas/config";
import { providerSend } from "@/lib/whatsapp/provider";
import { getChannel, defaultConnectedChannel } from "@/lib/whatsapp/channels";
import { windowOpen } from "@/lib/whatsapp/window";
import type { CurrentUser } from "@/lib/auth";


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
  // Idempotência: se esta cobrança já foi criada no provedor (asaasChargeId
  // gravado), não gera uma segunda no Asaas — devolve o link existente. Sem isto,
  // um reenvio/duplo-clique/retry ou dois caminhos de criação gerariam DUAS
  // cobranças no Asaas para o mesmo pagamento (link duplicado ao paciente e uma
  // cobrança órfã no provedor, que o webhook não concilia de volta a este payment).
  const [existingCharge] = await db
    .select({ asaasChargeId: payments.asaasChargeId, asaasInvoiceUrl: payments.asaasInvoiceUrl })
    .from(payments)
    .where(and(eq(payments.id, args.paymentId), eq(payments.companyId, args.companyId)))
    .limit(1);
  if (existingCharge?.asaasChargeId) {
    return { ok: true, invoiceUrl: existingCharge.asaasInvoiceUrl ?? undefined };
  }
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
const OPEN_STATUSES = ["pending", "sent", "awaiting", "partially_paid", "failed"] as const;
const OPEN = new Set<string>(OPEN_STATUSES);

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
// Confirma a consulta vinculada ao pagamento e devolve o resultado VERDADEIRO:
// "confirmed" quando a virada pending_payment→confirmed venceu; "released" quando
// havia consulta vinculada mas ela já não estava retida (reserva liberada/expirada
// antes do pagamento — não ressuscitamos, para não criar duplo-agendamento, igual
// ao caminho do webhook INC1253/INC1252); "none" quando a cobrança não tem consulta
// vinculada. No caso "released" o dinheiro entrou para um horário que já não existe:
// avisa o financeiro para conciliar (reagendar/estornar) — senão o recebimento
// manual mostraria "Pagamento confirmado" sem consulta, sem ninguém saber (§42/§52/§58).
async function confirmLinkedAppointment(
  user: CurrentUser,
  charge: { id: string; appointmentId: string | null; amountCents: number; clinicId?: string | null },
): Promise<"confirmed" | "released" | "none"> {
  if (!charge.appointmentId) return "none";
  const confirmed = await db
    .update(appointments)
    .set({ status: "confirmed" })
    .where(and(eq(appointments.id, charge.appointmentId), eq(appointments.status, "pending_payment"), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .returning({ id: appointments.id, patientId: appointments.patientId, bookedOnline: appointments.bookedOnline });
  const appt = confirmed[0];
  if (!appt) {
    // Pagamento órfão: consulta vinculada já não estava retida. Visível e acionável.
    await emitNotificationByCap({
      companyId: user.companyId,
      clinicId: charge.clinicId ?? null,
      event: "payment_received",
      title: "Pagamento sem consulta ativa",
      body: `${brl(charge.amountCents)} recebido, mas a reserva do horário já havia sido liberada. Concilie: reagendar o paciente ou estornar.`,
      href: "/financeiro",
      entityType: "payment",
      entityId: charge.id,
      dedupeKey: `payment_orphaned:${charge.id}`,
    });
    revalidatePath("/agenda");
    revalidatePath("/dashboard");
    return "released";
  }
  // Conversão "Schedule" (Meta CAPI) da reserva online pré-paga: o publicBook ADIA
  // o Schedule enquanto a consulta está retida (pending_payment), para não inflar a
  // conversão com reserva não paga — ele deve disparar AGORA, quando o pagamento
  // confirma a consulta. Sem isto, o funil Lead->Schedule->Purchase do agendamento
  // online pré-pago perdia o degrau do meio (os caminhos de pagamento só disparam
  // Purchase). Só para reserva online (a criação manual já dispara o Schedule no
  // ato, em appointments.ts) e só quando a virada de status venceu (RETURNING com
  // linha) — o que também evita disparo em dobro se o webhook pago chegar repetido
  // (enqueueCapiEvent não deduplica).
  if (appt.bookedOnline && appt.patientId) {
    await enqueueCapiEvent(user.companyId, { eventName: "Schedule", patientId: appt.patientId, sourceType: "appointment", sourceId: appt.id });
  }
  revalidatePath("/agenda");
  revalidatePath("/dashboard");
  return "confirmed";
}

// Consulta cancelada → cobrança(s) aberta(s) também precisam ser canceladas.
// É o espelho de cancelCharge (que já libera a consulta): sem isto, cancelar a
// consulta deixava a cobrança viva no provedor e o paciente podia ser cobrado
// por um horário que não existe mais. Não mexe na consulta (quem chama já a
// cancelou). Se o provedor recusar (live), a cobrança fica aberta com uma nota
// para o financeiro — nunca marcamos cancelada localmente uma cobrança que
// segue viva no Asaas.
export async function cancelOpenChargesForAppointment(companyId: string, appointmentId: string, reason: string): Promise<void> {
  const linked = await db
    .select({ id: payments.id, asaasChargeId: payments.asaasChargeId, status: payments.status })
    .from(payments)
    .where(and(eq(payments.appointmentId, appointmentId), eq(payments.companyId, companyId)));
  const toCancel = linked.filter((c) => OPEN.has(c.status));
  if (toCancel.length === 0) return;
  const cfg = toCancel.some((c) => c.asaasChargeId) ? await loadAsaasConfig(companyId) : null;
  for (const c of toCancel) {
    // Re-checa o status imediatamente antes de agir: a cobrança pode ter sido
    // paga/liquidada entre a leitura da lista acima e agora (ex. webhook pago do
    // Asaas). Evita chamar o provedor para cancelar uma cobrança que acabou de ser paga.
    const [fresh] = await db
      .select({ status: payments.status })
      .from(payments)
      .where(and(eq(payments.id, c.id), eq(payments.companyId, companyId)))
      .limit(1);
    if (!fresh || !OPEN.has(fresh.status)) continue;

    if (c.asaasChargeId && cfg?.connected) {
      const r = await providerCancelCharge({ mode: cfg.mode, apiKey: cfg.apiKey, chargeId: c.asaasChargeId });
      if (!r.ok) {
        await db.insert(paymentEvents).values({ companyId, paymentId: c.id, type: "note", label: "Falha ao cancelar no provedor", detail: `Consulta cancelada, mas o Asaas não cancelou a cobrança (${r.error ?? "erro"}). A cobrança segue aberta; cancele manualmente.`, actorId: null, actorName: null });
        continue;
      }
    }
    // Cancelamento local condicionado a AINDA estar aberta (+ RETURNING): o webhook
    // pago pode ter chegado durante a chamada ao provedor. Sem o guard, uma cobrança
    // efetivamente paga era sobrescrita para 'canceled' no banco — o financeiro
    // perdia o registro do recebimento. Só loga o evento se a virada venceu.
    const won = await db
      .update(payments)
      .set({ status: "canceled", canceledAt: new Date(), statusReason: reason })
      .where(and(eq(payments.id, c.id), eq(payments.companyId, companyId), inArray(payments.status, [...OPEN_STATUSES])))
      .returning({ id: payments.id });
    if (won.length === 0) continue; // ficou paga/liquidada nesse meio tempo; não sobrescreve
    await db.insert(paymentEvents).values({ companyId, paymentId: c.id, type: "canceled", label: "Cancelada", detail: reason, actorId: null, actorName: null });
  }
  revalidatePath("/financeiro");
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

  const amountCents = parseAmountCents(parsed.data.amount);
  if (!Number.isFinite(amountCents) || amountCents <= 0) return { error: "Valor inválido." };

  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, parsed.data.patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = rows[0];
  if (!patient || !assertClinicInScope(user, patient.clinicId)) {
    return { error: "Paciente fora do seu acesso." };
  }
  // Contato anonimizado (LGPD): não aceita NOVA cobrança — é atividade financeira nova
  // num titular apagado (e a descrição livre reintroduziria PII), além de inútil (sem
  // telefone/e-mail para enviar o link). Os registros financeiros EXISTENTES são
  // retidos por obrigação fiscal; o que se barra é criar um novo. Paridade com
  // createAppointment/addToWaitlist (INC 1666/1667).
  if (patient.lgpdStatus === "anonymized") {
    return { error: "Este contato foi anonimizado (LGPD). Não é possível criar novas cobranças." };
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
  if (!charge) return;
  // Corrida perdida: a cobrança saiu do estado aberto entre o carregamento da tela
  // (que só mostra as ações quando isOpen) e o clique — ex.: o webhook de pagamento
  // ou um cancelamento chegou nesse intervalo. Em vez de ignorar em silêncio,
  // registra na linha do tempo (mesma superfície de feedback do resto da página) e
  // revalida, para o operador ver por que o envio não aconteceu ("atualizamos a tela").
  if (!OPEN.has(charge.status)) {
    await logEvent(user, id, { type: "note", label: "Envio não realizado", detail: "A cobrança não está mais aberta (pode ter sido paga ou cancelada enquanto a tela estava aberta). Atualizamos a tela." });
    revalidateCharge(id);
    return;
  }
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

  // Registra a entrega (metadados) sem mexer no status. A transição pending->sent é
  // condicionada ao estado atual: se uma confirmação de pagamento (webhook/markPaid)
  // chegou enquanto empurrávamos o link pelo WhatsApp (janela de rede real do
  // pushLinkOverWhatsapp acima), o UPDATE de status casa ZERO linhas e a cobrança já
  // paga NÃO é ressuscitada de volta para "sent". Antes era um UPDATE sem trava de
  // estado (where id) que gravava `next` derivado do status lido (defasado) por cima.
  await db.update(payments).set({ sentAt: new Date(), sentChannel: channel, sentResult: "delivered" }).where(eq(payments.id, id));
  if (charge.status === "pending") {
    await db.update(payments).set({ status: "sent" }).where(and(eq(payments.id, id), eq(payments.status, "pending")));
  }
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
export type MarkPaidResult =
  | { ok: true; appointmentOutcome: "confirmed" | "released" | "none" }
  | { ok: false; reason: "not_found" | "not_open" | "race" };

// Núcleo com RESULTADO: quem confirma de dentro de uma conversa
// (operatorConfirmCharge) precisa saber se REALMENTE confirmou, para não exibir um
// "Pagamento confirmado" falso quando a cobrança já estava paga (pelo webhook) ou
// foi cancelada, ou quando perdeu a corrida da virada atômica. Regra "sem falso
// sucesso" (ophex-rbac-ux-design-rules §2).
export async function markPaidResult(formData: FormData): Promise<MarkPaidResult> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  if (!id) return { ok: false, reason: "not_found" };
  const charge = await loadCharge(user, id);
  if (!charge) return { ok: false, reason: "not_found" };
  if (!OPEN.has(charge.status)) return { ok: false, reason: "not_open" };
  const reason = String(formData.get("reason") ?? "").trim() || "Recebimento manual";

  // Transição OPEN→paid atômica: condiciona o UPDATE ao status aberto e só quem
  // de fato virou (RETURNING com linha) dispara os efeitos (CAPI Purchase, evento,
  // auditoria). Sem isto, dois recebimentos concorrentes — duplo clique, ou este
  // manual correndo junto com o webhook do Asaas — passavam ambos pelo OPEN.has e
  // contavam a conversão em dobro.
  const flipped = await db
    .update(payments)
    .set({ status: "paid", paidAt: new Date(), amountPaidCents: charge.amountCents, statusReason: reason })
    .where(and(eq(payments.id, id), inArray(payments.status, OPEN_STATUSES)))
    .returning({ id: payments.id });
  if (flipped.length === 0) { revalidateCharge(id); return { ok: false, reason: "race" }; }
  const appointmentOutcome = await confirmLinkedAppointment(user, charge);
  await enqueueCapiEvent(user.companyId, { eventName: "Purchase", patientId: charge.patientId, valueCents: charge.amountCents, sourceType: "payment", sourceId: id });
  const paidDetail = appointmentOutcome === "released"
    ? `${reason} — ATENÇÃO: a reserva do horário já havia sido liberada; nenhuma consulta foi confirmada (conciliar/estornar).`
    : reason;
  await logEvent(user, id, { type: "paid", label: "Pagamento recebido", detail: paidDetail, amountCents: charge.amountCents });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "payment.paid_manual", targetType: "payment", targetId: id, detail: `Registrou recebimento manual de ${brl(charge.amountCents)}.${appointmentOutcome === "released" ? " A reserva do horário já havia sido liberada: nenhuma consulta confirmada (conciliar/estornar)." : ""} ${reason}` },
  );
  revalidateCharge(id);
  return { ok: true, appointmentOutcome };
}

// Wrapper void para `<form action={markPaid}>` (financeiro): comportamento idêntico,
// o resultado é ignorado pelo form.
export async function markPaid(formData: FormData): Promise<void> {
  await markPaidResult(formData);
}

// Webhook pago do Asaas (fonte da verdade, spec 9.4). Simulado aqui para mostrar
// o fluxo real: só o webhook confirma a consulta, nunca um clique otimista.
export async function simulatePaidWebhook(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return;
  // Mesma transição atômica do markPaid/webhook real: só quem vira OPEN→paid
  // dispara CAPI/evento, para a simulação não contar a conversão em dobro quando
  // corre junto com outro recebimento.
  const flipped = await db
    .update(payments)
    .set({ status: "paid", paidAt: new Date(), amountPaidCents: charge.amountCents, statusReason: "Confirmado pelo webhook do Asaas" })
    .where(and(eq(payments.id, id), inArray(payments.status, OPEN_STATUSES)))
    .returning({ id: payments.id });
  if (flipped.length === 0) { revalidateCharge(id); return; }
  const simOutcome = await confirmLinkedAppointment(user, charge);
  await enqueueCapiEvent(user.companyId, { eventName: "Purchase", patientId: charge.patientId, valueCents: charge.amountCents, sourceType: "payment", sourceId: id });
  await logEvent(user, id, { type: "paid", label: "Pagamento confirmado (webhook Asaas)", detail: simOutcome === "released" ? "Pagamento confirmado, mas a reserva do horário já havia sido liberada: nenhuma consulta confirmada (conciliar/estornar)." : "Consulta vinculada confirmada automaticamente.", amountCents: charge.amountCents, system: true });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.paid_webhook", targetType: "payment", targetId: id, detail: `Webhook pago confirmou ${brl(charge.amountCents)}` });
  revalidateCharge(id);
}

// Pagamento parcial (spec 9.4): fica abaixo do devido; a consulta segue pendente.
export async function recordPartialPayment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge) return;
  // Corrida perdida (a cobrança saiu de aberta entre o render e o clique) e valor
  // inválido eram declínios silenciosos: o operador clicava "Registrar pagamento
  // parcial" e nada acontecia. Registra na linha do tempo (superfície de feedback
  // desta página) + revalida, para o motivo ficar visível (§52-56 / validação).
  if (!OPEN.has(charge.status)) {
    await logEvent(user, id, { type: "note", label: "Pagamento parcial não registrado", detail: "A cobrança não está mais aberta (pode ter sido paga ou cancelada enquanto a tela estava aberta). Atualizamos a tela." });
    revalidateCharge(id);
    return;
  }
  const addCents = parseAmountCents(String(formData.get("amount") ?? ""));
  if (!Number.isFinite(addCents) || addCents <= 0) {
    await logEvent(user, id, { type: "note", label: "Pagamento parcial não registrado", detail: "Valor inválido. Informe um valor maior que zero (ex.: 50,00)." });
    revalidateCharge(id);
    return;
  }

  // Read-modify-write do amountPaidCents sob row lock (SELECT ... FOR UPDATE):
  // sem isto, dois parciais concorrentes liam o mesmo amountPaidCents e o segundo
  // UPDATE sobrescrevia o primeiro — um pagamento somia (lost update). O lock
  // serializa a soma; quem chega depois da quitação (status já não aberto) sai sem
  // registrar, então a conversão/consulta também não dispara duas vezes.
  const applied = await db.transaction(async (tx) => {
    const [c] = await tx
      .select({ status: payments.status, amountCents: payments.amountCents, amountPaidCents: payments.amountPaidCents, appointmentId: payments.appointmentId, patientId: payments.patientId })
      .from(payments)
      .where(and(eq(payments.id, id), tenantFilter(user, payments.companyId, payments.clinicId)))
      .for("update");
    if (!c || !OPEN.has(c.status)) return null;
    const paid = c.amountPaidCents + addCents;
    const full = paid >= c.amountCents;
    const balance = Math.max(0, c.amountCents - paid);
    await tx
      .update(payments)
      .set({ status: full ? "paid" : "partially_paid", amountPaidCents: paid, paidAt: full ? new Date() : null, statusReason: full ? "Quitada em pagamentos parciais" : `Saldo restante ${brl(balance)}` })
      .where(eq(payments.id, id));
    return { full, balance, appointmentId: c.appointmentId, patientId: c.patientId, amountCents: c.amountCents };
  });
  if (!applied) {
    // Corrida perdida sob o lock: a cobrança foi quitada/alterada em paralelo entre
    // o load e a transação. Avisa e reflete o estado atual em vez de sair calado.
    await logEvent(user, id, { type: "note", label: "Pagamento parcial não registrado", detail: "A cobrança foi quitada ou alterada ao mesmo tempo. Atualizamos a tela." });
    revalidateCharge(id);
    return;
  }
  // Efeitos colaterais após o commit (fora do lock): não seguram a transação nem
  // sofrem rollback por uma chamada externa lenta.
  const partialOutcome = applied.full
    ? await confirmLinkedAppointment(user, { id, appointmentId: applied.appointmentId, amountCents: applied.amountCents })
    : "none";
  if (applied.full) await enqueueCapiEvent(user.companyId, { eventName: "Purchase", patientId: applied.patientId, valueCents: applied.amountCents, sourceType: "payment", sourceId: id });
  await logEvent(user, id, {
    type: applied.full ? "paid" : "partial_paid",
    label: applied.full ? "Pagamento recebido" : "Pagamento parcial recebido",
    detail: applied.full
      ? partialOutcome === "released"
        ? "Cobrança quitada, mas a reserva do horário já havia sido liberada: nenhuma consulta confirmada (conciliar/estornar)."
        : "Cobrança quitada."
      : `Recebido ${brl(addCents)} · saldo ${brl(applied.balance)}`,
    amountCents: addCents,
  });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.partial", targetType: "payment", targetId: id, detail: `Pagamento parcial de ${brl(addCents)} (saldo ${brl(applied.balance)})` });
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
  // Só marca falha se a cobrança ainda está em aberto: uma confirmação de pagamento
  // concorrente não pode ser sobrescrita por "failed".
  const failed = await db.update(payments).set({ status: "failed", failureReason: reasonLabel, statusReason: reasonLabel }).where(and(eq(payments.id, id), inArray(payments.status, [...OPEN_STATUSES]))).returning({ id: payments.id });
  if (!failed[0]) return revalidateCharge(id);
  await logEvent(user, id, { type: "failed", label: "Cartão recusado", detail: `${reasonLabel}. Oriente o paciente a tentar outro método; a reserva segue até expirar.`, system: true });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.failed", targetType: "payment", targetId: id, detail: `Cartão recusado: ${reasonLabel}` });
  revalidateCharge(id);
}

// Reserva/link expirado (spec 9.4): libera o horário da agenda.
// Resultado da expiração: expirar uma reserva solta o horário na agenda. Se o
// pagamento foi confirmado em paralelo, a cobrança NÃO é expirada (correto) — mas
// a UI não pode avisar "Reserva expirada." quando a reserva virou consulta paga.
// O desfecho real evita que o balcão diga ao paciente que a vaga está livre (§52).
export type ExpireChargeResult = { ok: true } | { ok: false; error: string };

export async function expireCharge(formData: FormData): Promise<ExpireChargeResult> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return { ok: false, error: "Esta cobrança não está mais em aberto (o pagamento pode ter sido confirmado). Atualizamos a tela." };
  // Condiciona a expiração ao estado em aberto (RETURNING): se o pagamento foi
  // confirmado em paralelo (webhook/markPaid) entre a leitura e aqui, NÃO expira a
  // cobrança paga nem solta/cancela a reserva da consulta já garantida.
  const expired = await db.update(payments).set({ status: "expired", expiredAt: new Date(), statusReason: "Pagamento não concluído na janela de reserva" }).where(and(eq(payments.id, id), inArray(payments.status, [...OPEN_STATUSES]))).returning({ id: payments.id });
  if (!expired[0]) {
    revalidateCharge(id);
    return { ok: false, error: "O pagamento foi confirmado antes da expiração. A reserva foi mantida; atualizamos a tela." };
  }
  if (charge.appointmentId) {
    await db
      .update(appointments)
      .set({ status: "canceled", canceledReason: "Reserva liberada: pagamento não concluído" })
      .where(and(eq(appointments.id, charge.appointmentId), eq(appointments.status, "pending_payment"), tenantFilter(user, appointments.companyId, appointments.clinicId)));
    // Liberar a reserva também devolve à fila de espera quem a tinha encaixado.
    await reopenWaitlistForAppointment(user, charge.appointmentId);
    revalidatePath("/agenda");
  }
  await logEvent(user, id, { type: "expired", label: "Reserva expirada", detail: "Horário liberado na agenda; pagamento não concluído na janela.", system: true });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.expired", targetType: "payment", targetId: id, detail: "Reserva expirada, horário liberado" });
  revalidateCharge(id);
  return { ok: true };
}

// Resultado do cancelamento: a UI (ConfirmReasonButton) precisa mostrar o
// desfecho REAL. Um cancelamento recusado pelo provedor, uma corrida perdida
// (cobrança paga nesse intervalo) ou uma cobrança que já não está aberta não
// podem virar o aviso "Cobrança cancelada." — seria dinheiro com falso sucesso.
export type CancelChargeResult = { ok: true } | { ok: false; error: string };

// Cancelar uma cobrança em aberto (motivo obrigatório, auditado).
export async function cancelCharge(formData: FormData): Promise<CancelChargeResult> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id || !reason) return { ok: false, error: "Informe o motivo para continuar." };
  const charge = await loadCharge(user, id);
  if (!charge || !OPEN.has(charge.status)) return { ok: false, error: "Esta cobrança não está mais aberta para cancelamento. Atualizamos a tela." };

  // §4.1: cancela a cobrança no provedor (Asaas) antes de marcar localmente. Se o
  // provedor recusar (live), nada é cancelado — a secretária vê o erro e tenta de
  // novo. Sandbox aceita de forma determinística.
  if (charge.asaasChargeId) {
    const cfg = await loadAsaasConfig(user.companyId);
    const r = await providerCancelCharge({ mode: cfg.mode, apiKey: cfg.apiKey, chargeId: charge.asaasChargeId });
    if (!r.ok) {
      await logEvent(user, id, { type: "note", label: "Falha ao cancelar no provedor", detail: `Asaas não cancelou a cobrança (${r.error ?? "erro"}). Nada foi alterado; tente novamente.`, system: true });
      revalidateCharge(id);
      return { ok: false, error: `O provedor não cancelou a cobrança (${r.error ?? "erro"}). Nada foi alterado; tente novamente.` };
    }
  }

  // Condiciona o cancelamento local ao estado em aberto (RETURNING): se o pagamento
  // foi confirmado em paralelo entre a leitura e aqui, não sobrescreve o pagamento
  // confirmado por "canceled" (o DB local permanece verdadeiro: pago).
  const canceled = await db.update(payments).set({ status: "canceled", canceledAt: new Date(), statusReason: reason }).where(and(eq(payments.id, id), inArray(payments.status, [...OPEN_STATUSES]))).returning({ id: payments.id });
  if (!canceled[0]) {
    await logEvent(user, id, { type: "note", label: "Cancelamento não aplicado", detail: "A cobrança mudou de estado (ex.: foi paga) antes do cancelamento. Nada foi alterado localmente.", system: true });
    revalidateCharge(id);
    return { ok: false, error: "A cobrança mudou de estado (ex.: foi paga) antes do cancelamento. Nada foi alterado." };
  }

  // Libera a reserva: se a cobrança segurava um horário (consulta em
  // pending_payment), cancelar a cobrança precisa soltar o horário, igual ao
  // expireCharge. Sem isto a consulta ficava presa em pending_payment para
  // sempre, bloqueando o horário na agenda (pending_payment conta como ocupado)
  // sem nunca poder ser paga nem confirmada.
  if (charge.appointmentId) {
    const freed = await db
      .update(appointments)
      .set({ status: "canceled", canceledReason: "Reserva liberada: cobrança cancelada" })
      .where(and(eq(appointments.id, charge.appointmentId), eq(appointments.status, "pending_payment"), tenantFilter(user, appointments.companyId, appointments.clinicId)))
      .returning({ id: appointments.id });
    if (freed.length > 0) {
      // Reserva liberada ao cancelar a cobrança: devolve à fila de espera quem a encaixou.
      await reopenWaitlistForAppointment(user, charge.appointmentId);
      // ...e tira o espelho da agenda do Google (mesma cadeia dos demais
      // cancelamentos). Best-effort (no-op se a reserva não tinha espelho).
      await removeAppointmentFromCalendar(user.companyId, charge.appointmentId);
      revalidatePath("/agenda");
    }
  }

  await logEvent(user, id, { type: "canceled", label: "Cancelada", detail: reason });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "payment.cancel", targetType: "payment", targetId: id, detail: `Cancelou uma cobrança: ${reason}` },
  );
  revalidateCharge(id);
  return { ok: true };
}

// Resultado do estorno: dinheiro de verdade devolvido no provedor, então a UI
// precisa do desfecho REAL. Um estorno recusado pelo provedor, uma corrida
// perdida, ou um valor inválido não podem deixar a tela presa em "Estornando..."
// nem alegar sucesso (§50/§52/§58). full distingue total de parcial no aviso.
export type RefundResult =
  | { ok: true; full: boolean; refundCents: number }
  | { ok: false; error: string };

// Estornar uma cobrança paga (gestão, motivo obrigatório, auditado). Total ou
// parcial; opcionalmente cancela a consulta vinculada (o usuário decide, 9.4).
export async function refundCharge(formData: FormData): Promise<RefundResult> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) return { ok: false, error: "Somente a gestão pode estornar uma cobrança." }; // estorno é alto risco: só gestão
  const id = String(formData.get("id") ?? "");
  const reason = String(formData.get("reason") ?? "").trim();
  if (!id || !reason) return { ok: false, error: "Informe o motivo do estorno para continuar." };
  const charge = await loadCharge(user, id);
  if (!charge || (charge.status !== "paid" && charge.status !== "partially_refunded")) return { ok: false, error: "Esta cobrança não está mais disponível para estorno. Atualizamos a tela." };
  const rawAmount = String(formData.get("amount") ?? "").trim();

  // Estorno serializado por bloqueio de linha (SELECT ... FOR UPDATE), igual ao
  // recordPartialPayment: dois estornos simultâneos da MESMA cobrança serializam, e
  // o "já estornado" + o teto (amountCents - já estornado) são relidos sob a trava.
  // Sem isto, dois parciais concorrentes liam o mesmo "já estornado" e pediam o
  // estorno em dobro no provedor, com o banco registrando só um (perda real). A
  // chamada ao provedor fica DENTRO da trava: se falhar nada é marcado (spec 4b) e
  // nunca há dois estornos no provedor. É operação rara e de alto valor, então
  // segurar a linha por uma chamada externa é aceitável.
  const result = await db.transaction(async (tx) => {
    const [c] = await tx
      .select({ status: payments.status, amountCents: payments.amountCents, amountRefundedCents: payments.amountRefundedCents, asaasChargeId: payments.asaasChargeId, appointmentId: payments.appointmentId, clinicId: payments.clinicId })
      .from(payments)
      .where(and(eq(payments.id, id), tenantFilter(user, payments.companyId, payments.clinicId)))
      .for("update");
    if (!c || (c.status !== "paid" && c.status !== "partially_refunded")) return { ok: false as const, reason: "race" as const };
    const refundableMax = c.amountCents - c.amountRefundedCents;
    const refundCents = rawAmount ? Math.min(parseAmountCents(rawAmount), refundableMax) : refundableMax;
    if (!Number.isFinite(refundCents) || refundCents <= 0) return { ok: false as const, reason: "amount" as const };
    const totalRefunded = c.amountRefundedCents + refundCents;
    const full = totalRefunded >= c.amountCents;

    // §4.2: solicita o estorno no provedor (Asaas) antes de marcar. Se falhar (live),
    // NADA é marcado como estornado (spec 4b: erro + nova tentativa). Sandbox aceita.
    // Só usa a forma "estorno total" (sem value, que o Asaas aplica sobre o valor
    // ORIGINAL da cobrança) quando NÃO há estorno anterior. Num estorno
    // parcial-depois-do-restante (full=true mas já havia parcial), refundCents é
    // menor que amountCents: mandar sem value pediria ao provedor o valor cheio e
    // poderia devolver em dobro o parcial já estornado — então enviamos o restante
    // exato (refundCents), que é sempre correto e não depende da semântica do Asaas.
    if (c.asaasChargeId) {
      const cfg = await loadAsaasConfig(user.companyId);
      const providerAmount = full && c.amountRefundedCents === 0 ? undefined : refundCents;
      const r = await providerRefundCharge({ mode: cfg.mode, apiKey: cfg.apiKey, chargeId: c.asaasChargeId, amountCents: providerAmount });
      if (!r.ok) return { ok: false as const, reason: "provider" as const, providerError: r.error ?? "erro" };
    }

    await tx
      .update(payments)
      .set({ status: full ? "refunded" : "partially_refunded", refundedAt: new Date(), amountRefundedCents: totalRefunded, statusReason: reason })
      .where(eq(payments.id, id));
    return { ok: true as const, refundCents, full, appointmentId: c.appointmentId, clinicId: c.clinicId, totalRefunded };
  });

  if (!result.ok) {
    if (result.reason === "provider") {
      await logEvent(user, id, { type: "note", label: "Falha ao estornar no provedor", detail: `Asaas não processou o estorno (${result.providerError}). Nada foi estornado; tente novamente.`, system: true });
      await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.refund_failed", targetType: "payment", targetId: id, detail: `Estorno recusado pelo provedor: ${result.providerError}` });
      revalidateCharge(id);
      return { ok: false, error: `O provedor não processou o estorno (${result.providerError}). Nada foi estornado; tente novamente.` };
    }
    revalidateCharge(id);
    return {
      ok: false,
      error: result.reason === "amount"
        ? "Valor de estorno inválido ou nada restante para estornar."
        : "A cobrança mudou de estado antes do estorno. Atualizamos a tela.",
    };
  }

  if (String(formData.get("cancelAppointment") ?? "") === "1" && result.appointmentId) {
    // Só cancela a consulta se o estado atual PERMITE ir a "canceled"
    // (VALID_TRANSITIONS): scheduled/pending_payment/confirmed. Uma consulta já
    // REALIZADA ("done") é terminal — estornar a cobrança de um atendimento que
    // aconteceu é legítimo (erro de cobrança, reclamação), mas não pode APAGAR o
    // fato de que a visita ocorreu virando-a "canceled" (transição proibida no mapa,
    // done:[]). Idem no_show/canceled. Sem esta guarda, o UPDATE cru aqui ignorava o
    // mapa de transições e rebaixava um "done" a "canceled", destruindo o registro
    // clínico-operacional do comparecimento. A fila de espera só reabre se a consulta
    // foi DE FATO cancelada agora (RETURNING), não quando o estorno não a tocou.
    const canceled = await db
      .update(appointments)
      .set({ status: "canceled", canceledReason: "Estorno da cobrança" })
      .where(and(
        eq(appointments.id, result.appointmentId),
        tenantFilter(user, appointments.companyId, appointments.clinicId),
        inArray(appointments.status, ["scheduled", "pending_payment", "confirmed"]),
      ))
      .returning({ id: appointments.id });
    if (canceled[0]) {
      // Cancelar a consulta no estorno também devolve à fila de espera quem a encaixou.
      await reopenWaitlistForAppointment(user, result.appointmentId);
      // ...e tira o espelho da agenda do Google (mesma cadeia dos demais
      // cancelamentos): sem isto, um horário liberado por estorno continuava
      // ocupando a agenda externa da clínica. Best-effort (no-op sem espelho).
      await removeAppointmentFromCalendar(user.companyId, result.appointmentId);
      revalidatePath("/agenda");
    }
  }

  await logEvent(user, id, {
    type: result.full ? "refunded" : "partial_refunded",
    label: result.full ? "Estornada" : "Estorno parcial",
    detail: `${brl(result.refundCents)} · ${reason}`,
    amountCents: result.refundCents,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "payment.refund", targetType: "payment", targetId: id, detail: `Estornou ${brl(result.refundCents)}${result.full ? "" : " (parcial)"}: ${reason}` },
  );
  // §13 evento de pagamento: avisa a equipe financeira do estorno (não só o operador
  // que clicou). O eco do webhook PAYMENT_REFUNDED sai "ignored" porque esta ação já
  // virou o status — então o aviso tem de partir daqui. Dedupe por cobrança+tipo,
  // igual ao caminho do webhook (um estorno pelo painel do provedor). Nunca lança.
  await emitNotificationByCap({
    companyId: user.companyId,
    clinicId: result.clinicId,
    event: "payment_refunded",
    title: result.full ? "Estorno confirmado" : "Estorno parcial confirmado",
    body: `Estorno de ${brl(result.refundCents)}${result.full ? "" : " (parcial)"} registrado.`,
    href: "/financeiro",
    entityType: "payment",
    entityId: id,
    dedupeKey: `payment_refunded:${id}:${result.full ? "total" : `partial:${result.totalRefunded}`}`,
  });
  revalidateCharge(id);
  return { ok: true, full: result.full, refundCents: result.refundCents };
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
  // Condiciona a "paid": um estorno concorrente (paid->refunded) não pode ser
  // sobrescrito por "in_dispute" com base num estado já defasado.
  const disputed = await db.update(payments).set({ status: "in_dispute", disputedAt: new Date(), statusReason: reason }).where(and(eq(payments.id, id), eq(payments.status, "paid"))).returning({ id: payments.id });
  if (!disputed[0]) return revalidateCharge(id);
  await logEvent(user, id, { type: "disputed", label: "Disputa aberta", detail: `${reason}. Consulta sinalizada; decisão é humana.`, system: true });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.dispute", targetType: "payment", targetId: id, detail: `Disputa aberta: ${reason}` });
  revalidateCharge(id);
}

// Resolução da disputa/chargeback (fecha o ciclo aberto por openDispute, que antes
// não tinha desfecho: a cobrança ficava presa em "in_dispute" para sempre e o valor
// sumia do "Recebido" sem volta). Ganha => a clínica manteve o dinheiro, volta a
// "paid". Perdida => o adquirente reverteu o valor (chargeback), vira "refunded" com
// o recebido marcado como estornado. Status-gated em "in_dispute" (RETURNING: uma
// ação concorrente não sobrescreve um estado já mudado). Não toca na consulta — a
// decisão clínica segue humana, como no abrir a disputa. Ação de gestão, auditada.
// Resultado da resolução: como o cancelamento de cobrança, a UI precisa do
// desfecho REAL. Uma corrida perdida (a disputa já foi resolvida noutro lugar)
// ou um estado que já mudou não podem virar "Disputa registrada" — seria um
// falso sucesso sobre dinheiro (§52).
export type ResolveDisputeResult = { ok: true } | { ok: false; error: string };

export async function resolveDispute(formData: FormData): Promise<ResolveDisputeResult> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  if (!MANAGEMENT.has(user.role)) return { ok: false, error: "Somente a gestão resolve uma disputa." };
  const id = String(formData.get("id") ?? "");
  const outcome = String(formData.get("outcome") ?? "");
  if (outcome !== "won" && outcome !== "lost") return { ok: false, error: "Desfecho inválido." };
  const charge = await loadCharge(user, id);
  if (!charge || charge.status !== "in_dispute") return { ok: false, error: "Esta disputa não está mais aberta. Atualizamos a tela." };
  const reason = String(formData.get("reason") ?? "").trim();
  if (outcome === "won") {
    const won = await db
      .update(payments)
      .set({ status: "paid", statusReason: reason || "Disputa ganha; valor mantido pela clínica." })
      .where(and(eq(payments.id, id), eq(payments.status, "in_dispute")))
      .returning({ id: payments.id });
    if (!won[0]) {
      revalidateCharge(id);
      return { ok: false, error: "A disputa mudou de estado antes da ação. Atualizamos a tela." };
    }
    await logEvent(user, id, { type: "reconciled", label: "Disputa resolvida (ganha)", detail: reason || "Valor mantido pela clínica.", system: true });
    await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.dispute_resolved", targetType: "payment", targetId: id, detail: `Disputa ganha${reason ? `: ${reason}` : ""}` });
  } else {
    const lost = await db
      .update(payments)
      .set({ status: "refunded", refundedAt: new Date(), amountRefundedCents: charge.amountPaidCents, statusReason: reason || "Disputa perdida; valor revertido pelo adquirente (chargeback)." })
      .where(and(eq(payments.id, id), eq(payments.status, "in_dispute")))
      .returning({ id: payments.id });
    if (!lost[0]) {
      revalidateCharge(id);
      return { ok: false, error: "A disputa mudou de estado antes da ação. Atualizamos a tela." };
    }
    await logEvent(user, id, { type: "refunded", label: "Disputa resolvida (perdida)", detail: reason || "Chargeback: valor revertido ao portador.", amountCents: charge.amountPaidCents, system: true });
    await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "payment.dispute_resolved", targetType: "payment", targetId: id, detail: `Disputa perdida (chargeback ${brl(charge.amountPaidCents)})${reason ? `: ${reason}` : ""}` });
  }
  revalidateCharge(id);
  return { ok: true };
}
