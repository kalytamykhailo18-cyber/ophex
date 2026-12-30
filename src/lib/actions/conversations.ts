"use server";

import { z } from "zod";
import { and, asc, eq, gt, inArray, isNull, isNotNull, ne, or } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { saoPauloWallNow } from "@/lib/tz";
import { waConversations, waConversationNotes, waConversationTags, tags, teams, whatsappChannels, waMessages, payments, appointments, services, patients, users } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { emitNotification } from "@/lib/notify";
import { createProviderCharge, markPaidResult, type MarkPaidResult } from "@/lib/actions/payments";
import { withContactLock } from "@/lib/inbox/contact-lock";
import { providerSend } from "@/lib/whatsapp/provider";

const brl = (cents: number) => `R$ ${(cents / 100).toFixed(2).replace(".", ",")}`;

// Garante que a conversa está no escopo do inquilino; devolve o id ou null.
async function ownedConversation(user: Awaited<ReturnType<typeof requireUser>>, conversationId: string) {
  if (!conversationId) return null;
  const rows = await db
    .select({ id: waConversations.id, status: waConversations.status, clinicId: waConversations.clinicId })
    .from(waConversations)
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

// Marca a conversa como resolvida ou reabre (§2.7).
export async function setConversationStatus(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const status = formData.get("status") === "resolved" ? "resolved" : "open";
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;
  // Transição condicionada a uma MUDANÇA real de status (ne + RETURNING): o status
  // lido é anterior à escrita. Sem isto, dois cliques em "Resolver"/"Reabrir" (ou um
  // POST repetido) gravavam DUAS trilhas "Marcou como resolvida"/"Reabriu" sem nada
  // mudar. Só o vencedor da transição audita — mesmo padrão dos toggles gated do app.
  const changed = await db
    .update(waConversations)
    .set({ status })
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId), ne(waConversations.status, status)))
    .returning({ id: waConversations.id });
  if (changed.length === 0) {
    revalidatePath("/mensagens");
    return;
  }
  await logAudit(user, { action: "conversation.status", targetType: "wa_conversation", targetId: conversationId, detail: status === "resolved" ? "Marcou a conversa como resolvida." : "Reabriu a conversa." });
  revalidatePath("/mensagens");
}

// §6.3 — um atendente assume a conversa: a IA para de responder (ai_paused).
export async function takeOverConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;
  // Só assume (e insere a nota/auditoria) quando há uma MUDANÇA real: a IA ainda não
  // estava pausada, ou a conversa ainda não era minha (assumir de outro humano, caso
  // do banner de conflito §4c). Sem este gate (RETURNING), um duplo clique em
  // "Assumir" inseria DUAS notas "Assumiu o atendimento (IA pausada)." na timeline que
  // a equipe lê, mais duas auditorias, sem nada mudar. isNull cobre a conversa ainda
  // sem responsável (ne a NULL não casaria).
  const claimed = await db
    .update(waConversations)
    .set({ aiPaused: true, assigneeId: user.id, unread: false })
    .where(and(
      eq(waConversations.id, conversationId),
      tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      or(ne(waConversations.aiPaused, true), isNull(waConversations.assigneeId), ne(waConversations.assigneeId, user.id)),
    ))
    .returning({ id: waConversations.id });
  if (claimed.length === 0) {
    revalidatePath("/mensagens");
    return;
  }
  await db.insert(waConversationNotes).values({ companyId: user.companyId, conversationId, authorId: user.id, authorName: user.name, body: "Assumiu o atendimento (IA pausada)." });
  await logAudit(user, { action: "conversation.takeover", targetType: "wa_conversation", targetId: conversationId, detail: "Assumiu o atendimento humano; a IA foi pausada nesta conversa." });
  revalidatePath("/mensagens");
}

// §6.3 — devolve a conversa para a IA retomar o atendimento (despausa).
export async function handBackToAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;
  // Só devolve (e insere a nota/auditoria) quando a IA estava de fato pausada: sem o
  // gate (eq aiPaused true + RETURNING), um duplo clique em "Devolver" inseria DUAS
  // notas "Devolveu o atendimento..." na timeline e duas auditorias sem nada mudar.
  const released = await db
    .update(waConversations)
    .set({ aiPaused: false })
    .where(and(
      eq(waConversations.id, conversationId),
      tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      eq(waConversations.aiPaused, true),
    ))
    .returning({ id: waConversations.id });
  if (released.length === 0) {
    revalidatePath("/mensagens");
    return;
  }
  await db.insert(waConversationNotes).values({ companyId: user.companyId, conversationId, authorId: user.id, authorName: user.name, body: "Devolveu o atendimento para a assistente virtual." });
  await logAudit(user, { action: "conversation.handback", targetType: "wa_conversation", targetId: conversationId, detail: "Devolveu a conversa para a IA retomar." });
  revalidatePath("/mensagens");
}

// §2b — adia a conversa: ela some das listas ativas até o horário escolhido
// (ou até uma nova mensagem do paciente chegar, que reativa automaticamente).
// Serve para "volto a isto depois" sem perder a conversa de vista.
export async function snoozeConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;
  const untilRaw = String(formData.get("until") ?? "").trim();
  const until = untilRaw ? new Date(untilRaw) : null;
  if (!until || Number.isNaN(until.getTime())) return;
  // Não aceita um horário no passado nem além de 60 dias.
  const now = Date.now();
  if (until.getTime() <= now || until.getTime() > now + 60 * 24 * 60 * 60 * 1000) return;
  // Só adia (e audita) quando há uma MUDANÇA real: espelha unsnooze/takeover/handback,
  // que ganharam o gate (RETURNING) para que um duplo clique no mesmo horário — ou
  // re-adiar para o instante já gravado — não escreva uma segunda trilha "Adiou a
  // conversa até ..." sem nada mudar (§12, trilha limpa). O estado final continua
  // "adiada até X", então o aviso do cliente permanece verdadeiro. tenantFilter também
  // no UPDATE como defesa em profundidade (além do ownedConversation acima).
  const snoozed = await db
    .update(waConversations)
    .set({ snoozedUntil: until })
    .where(and(
      eq(waConversations.id, conversationId),
      tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      or(isNull(waConversations.snoozedUntil), ne(waConversations.snoozedUntil, until)),
    ))
    .returning({ id: waConversations.id });
  if (snoozed.length === 0) {
    revalidatePath("/mensagens");
    return;
  }
  await logAudit(user, { action: "conversation.snooze", targetType: "wa_conversation", targetId: conversationId, detail: `Adiou a conversa até ${until.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.` });
  revalidatePath("/mensagens");
}

// §2b — reativa uma conversa adiada antes do horário (limpa o snooze).
export async function unsnoozeConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;
  // Só limpa (e audita) quando a conversa estava DE FATO adiada: sem o gate
  // (isNotNull snoozedUntil + RETURNING), um clique em "Reativar" numa conversa que
  // já não estava adiada — ou um duplo clique depois do snooze já ter sido limpo
  // (inclusive pela reativação automática na chegada de uma mensagem) — gravava uma
  // trilha "Reativou a conversa adiada." sem nada mudar. Espelha o snoozeConversation
  // e os demais toggles gated do inbox.
  const cleared = await db
    .update(waConversations)
    .set({ snoozedUntil: null })
    .where(and(eq(waConversations.id, conversationId), isNotNull(waConversations.snoozedUntil)))
    .returning({ id: waConversations.id });
  if (cleared.length === 0) {
    revalidatePath("/mensagens");
    return;
  }
  await logAudit(user, { action: "conversation.unsnooze", targetType: "wa_conversation", targetId: conversationId, detail: "Reativou a conversa adiada." });
  revalidatePath("/mensagens");
}

// Fase 8 §4 — "função de escolha": a equipe ENVIA a cobrança de dentro da
// conversa (o link aparece no mesmo thread), sem ir ao financeiro. Mesma regra de
// pré-pagamento e mesma trilha de auditoria do caminho da IA. Gated por
// finance.view: uma secretária sem financeiro vê a conversa mas não emite.
export type OperatorSendResult =
  | { ok: true; sent: boolean; reused: boolean }
  | { ok: false; reason: "no_patient" | "no_amount" };

export async function operatorSendCharge(formData: FormData): Promise<OperatorSendResult> {
  const user = await requireUser();
  await assertCap(user, "finance.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const rows = await db
    .select({ id: waConversations.id, clinicId: waConversations.clinicId, patientId: waConversations.patientId, channelId: waConversations.channelId, phone: waConversations.phone })
    .from(waConversations)
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .limit(1);
  const conv = rows[0];
  // Sem falso sucesso: uma conversa sem paciente vinculado não pode gerar cobrança.
  if (!conv || !conv.patientId || !conv.clinicId) return { ok: false, reason: "no_patient" };

  const serviceId = String(formData.get("serviceId") ?? "").trim();
  let amountCents = Math.round(Number(formData.get("amountCents") ?? 0));
  let description = "Cobrança enviada pela equipe";
  if (serviceId) {
    const svc = (await db.select({ name: services.name, priceCents: services.priceCents, insurancePriceCents: services.insurancePriceCents }).from(services).where(and(eq(services.id, serviceId), eq(services.companyId, user.companyId))).limit(1))[0];
    if (svc) {
      const payerType = (await db.select({ payerType: patients.payerType }).from(patients).where(eq(patients.id, conv.patientId)).limit(1))[0]?.payerType ?? "private";
      amountCents = payerType === "insurance" && svc.insurancePriceCents != null ? svc.insurancePriceCents : svc.priceCents;
      description = `${svc.name} (enviada pela equipe)`;
    }
  }
  if (!amountCents || amountCents <= 0) return { ok: false, reason: "no_amount" };

  // Vincula à próxima consulta futura do paciente (se houver), para que a
  // confirmação do pagamento libere/confirme o horário — mesma regra da IA.
  const appt = (await db
    .select({ id: appointments.id })
    .from(appointments)
    .where(and(eq(appointments.companyId, user.companyId), eq(appointments.patientId, conv.patientId), inArray(appointments.status, ["scheduled", "confirmed", "pending_payment"]), gt(appointments.startsAt, saoPauloWallNow())))
    .orderBy(asc(appointments.startsAt))
    .limit(1))[0];

  const paymentValues: typeof payments.$inferInsert = { companyId: user.companyId, clinicId: conv.clinicId, patientId: conv.patientId, appointmentId: appt?.id ?? null, description, amountCents, method: "pix", status: "pending", sentAt: new Date(), sentChannel: "whatsapp", sentResult: "Link enviado pela equipe pelo inbox." };
  // Dedup de cobrança por consulta, igual ao caminho da IA (doGeneratePaymentLink):
  // quando a cobrança é vinculada a uma consulta, serializa a seção crítica
  // (re-check + insert) sob o MESMO advisory lock por (empresa, consulta) usado pela
  // IA ("pay:<apptId>"). Sem isto, um duplo-clique, dois operadores, OU o operador
  // cobrando uma consulta que JÁ tem cobrança aberta (ex.: pré-pagamento criado pela
  // assistente) geravam um SEGUNDO link/cobrança Asaas vivo para a MESMA consulta — o
  // paciente podia pagar os dois (cobrança dobrada de dinheiro real). O 2o pedido
  // espera o 1o comitar, relê a cobrança recém-criada e a reaproveita. Cobrança avulsa
  // (sem consulta) não tem chave de dedup: insere direto, como antes. A chamada externa
  // createProviderCharge fica FORA do lock. Reusa também o valor REAL da cobrança
  // aberta na mensagem/trilha (pode diferir do recém-calculado), para não anunciar ao
  // paciente um valor diferente do link que ele vai receber.
  let p: { id: string };
  let reused = false;
  let reusedInvoiceUrl: string | null = null;
  let displayCents = amountCents;
  if (appt?.id) {
    const apptId = appt.id;
    const claim = await withContactLock(user.companyId, `pay:${apptId}`, async (tx) => {
      const [existing] = await tx
        .select({ id: payments.id, invoiceUrl: payments.asaasInvoiceUrl, amountCents: payments.amountCents })
        .from(payments)
        .where(and(eq(payments.companyId, user.companyId), eq(payments.appointmentId, apptId), inArray(payments.status, ["pending", "sent", "awaiting", "partially_paid", "failed"])))
        .limit(1);
      if (existing) return { reused: true as const, id: existing.id, invoiceUrl: existing.invoiceUrl, amountCents: existing.amountCents };
      const [created] = await tx.insert(payments).values(paymentValues).returning({ id: payments.id });
      return { reused: false as const, id: created.id };
    });
    p = { id: claim.id };
    if (claim.reused) {
      reused = true;
      reusedInvoiceUrl = claim.invoiceUrl ?? null;
      displayCents = claim.amountCents;
    }
  } else {
    const [created] = await db.insert(payments).values(paymentValues).returning({ id: payments.id });
    p = created;
  }

  // Só cria uma cobrança NOVA no provedor quando não reaproveitou uma aberta.
  const charge = reused
    ? { ok: !!reusedInvoiceUrl, invoiceUrl: reusedInvoiceUrl }
    : await createProviderCharge({ companyId: user.companyId, paymentId: p.id, method: "pix", amountCents, dueDate: null, description, customerName: undefined });

  const linkLine = charge.ok && charge.invoiceUrl ? ` Segue o link para pagar: ${charge.invoiceUrl}` : " Em instantes você recebe o link.";
  const body = `Olá! Para seguir com o seu atendimento, preparei a cobrança de ${brl(displayCents)} via PIX.${linkLine}`;
  const chan = conv.channelId ? (await db.select({ mode: whatsappChannels.mode, phoneNumberId: whatsappChannels.phoneNumberId }).from(whatsappChannels).where(eq(whatsappChannels.id, conv.channelId)).limit(1))[0] : null;
  // Default = NÃO enviada: sem isto, uma conversa sem canal de WhatsApp (ex.: um
  // lead criado à mão por createLead nasce com channelId nulo) ou sem telefone
  // pulava o providerSend mas gravava a mensagem como "sent" — uma cobrança que
  // aparece "entregue" sem nunca ter saído. A cobrança (link) é criada mesmo assim;
  // a mensagem fica "failed" com o motivo, para a equipe enviar o link por outra via.
  let sent: { ok: boolean; providerMessageId?: string; error?: string } = { ok: false, error: "Sem canal de WhatsApp conectado nesta conversa para enviar a mensagem." };
  if (chan && conv.phone) sent = await providerSend({ mode: chan.mode, phoneNumberId: chan.phoneNumberId, toPhone: conv.phone, kind: "text", body });
  await db.insert(waMessages).values({ companyId: user.companyId, conversationId, channelId: conv.channelId, direction: "out", kind: "text", body, providerMessageId: sent.ok ? sent.providerMessageId ?? null : null, status: sent.ok ? "sent" : "failed", statusDetail: sent.ok ? null : sent.error });
  await db.update(waConversations).set({ lastMessageAt: new Date() }).where(eq(waConversations.id, conversationId));
  await logAudit(user, { action: "payment.sent_inbox", targetType: "payment", targetId: p.id, detail: `${reused ? "Reenviou a cobrança aberta" : "Enviou a cobrança"} de ${brl(displayCents)} pelo inbox${appt ? " (vinculada à próxima consulta)" : ""}.` });
  revalidatePath("/mensagens");
  // sent=false → a cobrança/link foi criada, mas a mensagem não saiu (sem canal/telefone);
  // o cliente avisa a equipe para enviar o link por outra via (sem falso sucesso).
  return { ok: true, sent: sent.ok, reused };
}

// Fase 8 §4 — a equipe CONFIRMA o pagamento de dentro da conversa (mesma lógica
// do financeiro: marca pago, libera a consulta vinculada, registra e audita).
// Reaproveita markPaidResult (gated por finance.view) e revalida o inbox. Devolve
// o RESULTADO para o cliente não exibir um sucesso falso quando nada mudou (regra
// "sem falso sucesso"): cobrança já paga/cancelada, corrida perdida, ou inexistente.
export async function operatorConfirmCharge(formData: FormData): Promise<MarkPaidResult> {
  const r = await markPaidResult(formData);
  revalidatePath("/mensagens");
  return r;
}

const noteSchema = z.object({ conversationId: z.string().uuid(), body: z.string().trim().min(1).max(2000) });

// Adiciona uma nota interna (§2.6): só a equipe vê; nunca vai ao paciente.
export async function addConversationNote(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const parsed = noteSchema.safeParse({ conversationId: formData.get("conversationId"), body: formData.get("noteBody") });
  if (!parsed.success) return;
  const conv = await ownedConversation(user, parsed.data.conversationId);
  if (!conv) return;
  const [note] = await db
    .insert(waConversationNotes)
    .values({
      companyId: user.companyId,
      conversationId: parsed.data.conversationId,
      authorId: user.id,
      authorName: user.name,
      body: parsed.data.body,
    })
    .returning({ id: waConversationNotes.id });
  await logAudit(user, { action: "conversation.note", targetType: "wa_conversation", targetId: parsed.data.conversationId, detail: "Registrou uma nota interna na conversa." });

  // @menção (spec §558): avisa os colegas mencionados. Só confia em ids que são
  // da empresa, ativos, com inbox, diferentes do autor, e cujo "@Nome" ainda
  // aparece no texto salvo (defende contra ids obsoletos vindos do cliente).
  const mentionIds = String(formData.get("mentions") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-f-]{36}$/i.test(s));
  if (note && mentionIds.length) {
    const candidates = await db
      .select({ id: users.id, name: users.name, clinicId: users.clinicId })
      .from(users)
      .where(and(eq(users.companyId, user.companyId), eq(users.active, true), inArray(users.id, mentionIds)))
      .limit(20);
    for (const c of candidates) {
      if (c.id === user.id) continue;
      if (!parsed.data.body.includes(`@${c.name}`)) continue;
      // Escopo de acesso: o inbox é filtrado por clínica (tenantFilter). Não
      // notificar — nem vazar o trecho da nota a — um colega restrito a outra
      // clínica que não conseguiria abrir esta conversa. Usuário company-wide
      // (clinicId null) sempre pode; restrito só se for a clínica da conversa.
      if (c.clinicId && conv.clinicId && c.clinicId !== conv.clinicId) continue;
      await emitNotification({
        userId: c.id,
        companyId: user.companyId,
        event: "mention",
        title: `${user.name} mencionou você numa nota`,
        body: parsed.data.body.slice(0, 160),
        href: `/mensagens?c=${parsed.data.conversationId}`,
        entityType: "wa_conversation",
        entityId: parsed.data.conversationId,
        dedupeKey: `mention:${note.id}:${c.id}`,
      });
    }
  }
  revalidatePath("/mensagens");
}

// Ações em lote na lista do inbox (spec §549): marcar lida/não lida, resolver/
// reabrir, atribuir, etiquetar várias conversas de uma vez. Só opera sobre
// conversas do próprio inquilino. Devolve um RESULTADO (não void) para o cliente
// não exibir "N atualizadas" falso quando nada era válido ou parte ficou fora do
// acesso — regra "sem falso sucesso" + "resultado parcial visível" (§2).
export type BulkOpResult =
  | { ok: true; affected: number; requested: number }
  | { ok: false; reason: "no_selection" | "none_in_scope" | "invalid_assignee" | "invalid_tag" | "unknown_op" };

export async function bulkConversationOp(formData: FormData): Promise<BulkOpResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const op = String(formData.get("op") ?? "");
  const ids = String(formData.get("ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-f-]{36}$/i.test(s));
  if (!ids.length) return { ok: false, reason: "no_selection" };

  // Escopo: só conversas desta empresa/clínica.
  const owned = await db
    .select({ id: waConversations.id })
    .from(waConversations)
    .where(and(inArray(waConversations.id, ids), tenantFilter(user, waConversations.companyId, waConversations.clinicId)));
  const ownedIds = owned.map((o) => o.id);
  if (!ownedIds.length) return { ok: false, reason: "none_in_scope" };

  const scope = and(inArray(waConversations.id, ownedIds), eq(waConversations.companyId, user.companyId));

  if (op === "read" || op === "unread") {
    await db.update(waConversations).set({ unread: op === "unread" }).where(scope);
  } else if (op === "resolve" || op === "reopen") {
    await db.update(waConversations).set({ status: op === "resolve" ? "resolved" : "open" }).where(scope);
  } else if (op === "assign") {
    const assigneeId = String(formData.get("assigneeId") ?? "").trim();
    let valid: string | null = null;
    if (assigneeId) {
      const u = await db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.id, assigneeId), eq(users.companyId, user.companyId), eq(users.active, true)))
        .limit(1);
      if (!u[0]) return { ok: false, reason: "invalid_assignee" };
      valid = u[0].id;
    }
    await db.update(waConversations).set({ assigneeId: valid }).where(scope);
  } else if (op === "tag") {
    const tagId = String(formData.get("tagId") ?? "").trim();
    const tag = await db.select({ id: tags.id }).from(tags).where(and(eq(tags.id, tagId), eq(tags.companyId, user.companyId))).limit(1);
    if (!tag[0]) return { ok: false, reason: "invalid_tag" };
    await db
      .insert(waConversationTags)
      .values(ownedIds.map((cid) => ({ companyId: user.companyId, conversationId: cid, tagId: tag[0].id })))
      .onConflictDoNothing();
  } else {
    return { ok: false, reason: "unknown_op" };
  }

  await logAudit(user, { action: "conversation.bulk", targetType: "wa_conversation", targetId: ownedIds[0], detail: `Ação em lote (${op}) em ${ownedIds.length} conversa(s).` });
  revalidatePath("/mensagens");
  return { ok: true, affected: ownedIds.length, requested: ids.length };
}

const tagSchema = z.object({ conversationId: z.string().uuid(), tagId: z.string().uuid() });

// Aplica uma etiqueta da empresa à conversa (§2.4/§4.1).
export async function tagConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const parsed = tagSchema.safeParse({ conversationId: formData.get("conversationId"), tagId: formData.get("tagId") });
  if (!parsed.success) return;
  const conv = await ownedConversation(user, parsed.data.conversationId);
  if (!conv) return;
  // A etiqueta precisa ser da empresa.
  const tag = await db.select({ id: tags.id, name: tags.name }).from(tags).where(and(eq(tags.id, parsed.data.tagId), eq(tags.companyId, user.companyId))).limit(1);
  if (!tag[0]) return;
  // Só audita quando a etiqueta de fato ENTROU: o insert é idempotente
  // (onConflictDoNothing pelo unique conversa+etiqueta), mas sem checar o RETURNING a
  // auditoria gravava "Etiquetou a conversa" de novo a cada reaplicação da mesma
  // etiqueta (duplo-clique / reseleção), sem nada mudar. Espelha o applyTag (tags.ts).
  const inserted = await db
    .insert(waConversationTags)
    .values({ companyId: user.companyId, conversationId: parsed.data.conversationId, tagId: parsed.data.tagId })
    .onConflictDoNothing()
    .returning({ id: waConversationTags.id });
  if (inserted[0]) {
    await logAudit(user, { action: "conversation.tag", targetType: "wa_conversation", targetId: parsed.data.conversationId, targetLabel: tag[0].name, detail: `Etiquetou a conversa com "${tag[0].name}".` });
  }
  revalidatePath("/mensagens");
}

// Atribui a conversa a um setor/equipe (§4.2/§4.4). "" = sem setor.
export async function assignConversationTeam(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const teamIdRaw = String(formData.get("teamId") ?? "").trim();
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;

  let teamId: string | null = null;
  let teamName = "sem setor";
  if (teamIdRaw) {
    const t = await db.select({ id: teams.id, name: teams.name }).from(teams).where(and(eq(teams.id, teamIdRaw), eq(teams.companyId, user.companyId))).limit(1);
    if (!t[0]) return;
    teamId = t[0].id;
    teamName = t[0].name;
  }
  await db.update(waConversations).set({ assignedTeamId: teamId }).where(eq(waConversations.id, conversationId));
  await logAudit(user, { action: "conversation.team", targetType: "wa_conversation", targetId: conversationId, targetLabel: teamName, detail: `Encaminhou a conversa para o setor: ${teamName}.` });
  revalidatePath("/mensagens");
}

// Move a conversa para outro número oficial conectado (§4.4).
export async function routeConversationToChannel(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const channelId = String(formData.get("channelId") ?? "").trim();
  const conv = await ownedConversation(user, conversationId);
  if (!conv || !channelId) return;
  const ch = await db
    .select({ id: whatsappChannels.id, label: whatsappChannels.label })
    .from(whatsappChannels)
    .where(and(eq(whatsappChannels.id, channelId), eq(whatsappChannels.companyId, user.companyId), eq(whatsappChannels.status, "connected")))
    .limit(1);
  if (!ch[0]) return;
  await db.update(waConversations).set({ channelId: ch[0].id }).where(eq(waConversations.id, conversationId));
  await logAudit(user, { action: "conversation.route", targetType: "wa_conversation", targetId: conversationId, targetLabel: ch[0].label, detail: `Moveu a conversa para o número "${ch[0].label}".` });
  revalidatePath("/mensagens");
}

export async function untagConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const parsed = tagSchema.safeParse({ conversationId: formData.get("conversationId"), tagId: formData.get("tagId") });
  if (!parsed.success) return;
  const conv = await ownedConversation(user, parsed.data.conversationId);
  if (!conv) return;
  await db
    .delete(waConversationTags)
    .where(and(eq(waConversationTags.conversationId, parsed.data.conversationId), eq(waConversationTags.tagId, parsed.data.tagId), eq(waConversationTags.companyId, user.companyId)));
  revalidatePath("/mensagens");
}
