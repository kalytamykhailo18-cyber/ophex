"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { waConversations, waMessages, patients, whatsappTemplates, automationJobs, integrations } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { parseSaoPauloLocal } from "@/lib/tz";
import { getChannel, defaultConnectedChannel } from "@/lib/whatsapp/channels";
import { randomUUID } from "crypto";
import { providerSend } from "@/lib/whatsapp/provider";
import { windowOpen } from "@/lib/whatsapp/window";
import { waMediaFor, tenantMediaPath, MAX_MEDIA_KB } from "@/lib/whatsapp/media";

type SendableChannel = { id: string; mode: string; phoneNumberId: string | null };

// Resolve o número por onde enviar: o da conversa, senão o número conectado
// padrão da empresa. null = nenhum número conectado (envio fica como falha).
async function channelForConversation(user: Awaited<ReturnType<typeof requireUser>>, convChannelId: string | null): Promise<SendableChannel | null> {
  if (convChannelId) {
    const c = await getChannel(user, convChannelId);
    if (c && c.status === "connected") return { id: c.id, mode: c.mode, phoneNumberId: c.phoneNumberId };
  }
  const d = await defaultConnectedChannel(user);
  return d ? { id: d.id, mode: d.mode, phoneNumberId: d.phoneNumberId } : null;
}

// Canais extras (Instagram/e-mail): a saída só tem como acontecer se a integração
// estiver conectada. A chave em integrations é "instagram" para o Instagram e
// "gmail" para o e-mail. Devolve true só quando há conexão ativa (status !=
// not_connected) — espelho da entrada (resolveInstagramConnection/resolveEmailConnection
// recusam not_connected). Sem isto, a secretária respondendo num canal desconectado
// veria "enviada" para uma mensagem que não saiu (regra dura: nunca alegar um envio
// que não aconteceu).
async function extraChannelConnected(companyId: string, platform: "instagram" | "email"): Promise<boolean> {
  const key = platform === "email" ? "gmail" : "instagram";
  const [row] = await db
    .select({ status: integrations.status })
    .from(integrations)
    .where(and(eq(integrations.companyId, companyId), eq(integrations.key, key)))
    .limit(1);
  return !!row && row.status !== "not_connected";
}
const extraChannelOfflineLabel = (platform: "instagram" | "email") =>
  platform === "email" ? "O e-mail não está conectado." : "O Instagram não está conectado.";

// Resultado discriminado do envio livre (§52-56): a bolha otimista precisa saber
// se o envio foi aceito ou recusado para não ficar presa em "enviando". Espelha
// RetryResult; "offline" cobre canal extra (Instagram/e-mail) desconectado.
export type SendResult =
  | { ok: true }
  | { ok: false; reason: "gone" | "consent" | "window" | "nochannel" | "offline" | "provider" | "error" | "unsupported" | "toobig" | "template"; detail?: string };

export async function sendMessage(formData: FormData): Promise<SendResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  if (!conversationId || !body) return { ok: false, reason: "gone" };

  // Conversa precisa estar no escopo do inquilino. Já trazemos o consentimento
  // do contato vinculado para bloquear envio quando ele tiver sido retirado.
  const rows = await db
    .select({ id: waConversations.id, phone: waConversations.phone, platform: waConversations.platform, channelId: waConversations.channelId, windowExpiresAt: waConversations.windowExpiresAt, consent: patients.consentStatus })
    .from(waConversations)
    .leftJoin(patients, eq(waConversations.patientId, patients.id))
    .where(
      and(
        eq(waConversations.id, conversationId),
        tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      ),
    )
    .limit(1);
  if (!rows[0]) return { ok: false, reason: "gone" };
  const conv = rows[0];
  // Consentimento LGPD retirado: envio ao paciente bloqueado (spec 5.3 / 6.1).
  // Pode acontecer depois que a tela carregou (STOP recebido por webhook), por
  // isso devolvemos o motivo em vez de sumir em silêncio.
  if (conv.consent === "withdrawn") return { ok: false, reason: "consent" };

  // Canais extras (Fase 7 §1.1 Instagram, §1.2 e-mail): a resposta sai pela API do
  // canal (Graph API do Instagram, ou a conta Google da clínica no e-mail), não
  // pelo WhatsApp. No DEV (sandbox) a saída é registrada como enviada para
  // exercitar o fluxo; o envio real depende das credenciais da Meta/Google.
  if (conv.platform === "instagram" || conv.platform === "email") {
    // Integração desconectada = a mensagem não tem como sair: registra falha
    // honesta, como o WhatsApp sem número conectado, em vez de marcar "enviada".
    const connected = await extraChannelConnected(user.companyId, conv.platform);
    await db.insert(waMessages).values({
      companyId: user.companyId,
      conversationId,
      channelId: null,
      direction: "out",
      senderUserId: user.id,
      kind: "text",
      body,
      status: connected ? "sent" : "failed",
      statusDetail: connected ? null : extraChannelOfflineLabel(conv.platform),
    });
    await db.update(waConversations).set({ lastMessageAt: new Date(), unread: false }).where(eq(waConversations.id, conversationId));
    revalidatePath("/mensagens");
    return connected ? { ok: true } : { ok: false, reason: "offline", detail: extraChannelOfflineLabel(conv.platform) };
  }

  // Fora da janela de 24h (§1.5): texto livre é bloqueado; só um modelo aprovado
  // reabre a conversa (via sendTemplate). A UI já esconde o campo nesse estado,
  // mas a janela pode fechar enquanto a conversa está aberta — devolve o motivo.
  if (!windowOpen(conv.windowExpiresAt)) return { ok: false, reason: "window" };

  const channel = await channelForConversation(user, conv.channelId);

  // Sem número conectado: a mensagem fica registrada como falha, visível para a
  // secretária reenviar quando um número for conectado (§1.8).
  if (!channel) {
    await db.insert(waMessages).values({
      companyId: user.companyId,
      conversationId,
      direction: "out",
      senderUserId: user.id,
      kind: "text",
      body,
      status: "failed",
      statusDetail: "Nenhum número de WhatsApp conectado.",
    });
    await db.update(waConversations).set({ lastMessageAt: new Date(), unread: false }).where(eq(waConversations.id, conversationId));
    revalidatePath("/mensagens");
    return { ok: false, reason: "nochannel", detail: "Nenhum número de WhatsApp conectado." };
  }

  const result = await providerSend({
    mode: channel.mode,
    phoneNumberId: channel.phoneNumberId,
    toPhone: conv.phone ?? "",
    kind: "text",
    body,
  });

  await db.insert(waMessages).values({
    companyId: user.companyId,
    conversationId,
    channelId: channel.id,
    direction: "out",
    senderUserId: user.id,
    kind: "text",
    body,
    providerMessageId: result.ok ? result.providerMessageId : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? null : result.error,
  });
  await db
    .update(waConversations)
    .set({ lastMessageAt: new Date(), unread: false, channelId: channel.id })
    .where(eq(waConversations.id, conversationId));

  revalidatePath("/mensagens");
  return result.ok ? { ok: true } : { ok: false, reason: "provider", detail: result.error };
}

// Envia mídia ou documento (§1.7). O arquivo é guardado por inquilino (referência
// com o companyId no caminho; os bytes ficam a cargo do módulo de arquivos, como
// no resto do app). Exige a janela de 24h aberta, como qualquer envio livre.
export async function sendMedia(formData: FormData): Promise<SendResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const fileName = String(formData.get("fileName") ?? "").trim();
  const caption = String(formData.get("caption") ?? "").trim();
  const sizeKb = Number(formData.get("sizeKb") ?? 0) || 0;
  if (!conversationId || !fileName) return { ok: false, reason: "gone" };

  const media = waMediaFor(fileName);
  if (!media) return { ok: false, reason: "unsupported" }; // tipo não suportado
  if (sizeKb > MAX_MEDIA_KB) return { ok: false, reason: "toobig" }; // acima de 20 MB

  const rows = await db
    .select({ id: waConversations.id, phone: waConversations.phone, platform: waConversations.platform, channelId: waConversations.channelId, windowExpiresAt: waConversations.windowExpiresAt, consent: patients.consentStatus })
    .from(waConversations)
    .leftJoin(patients, eq(waConversations.patientId, patients.id))
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .limit(1);
  if (!rows[0]) return { ok: false, reason: "gone" };
  const conv = rows[0];
  if (conv.consent === "withdrawn") return { ok: false, reason: "consent" };

  const mediaUrl = tenantMediaPath(user.companyId, randomUUID(), fileName);

  // Canais extras (Instagram/e-mail): como no texto (sendMessage), o anexo sai pela
  // API do próprio canal, NÃO pelo WhatsApp. A janela de 24h é um conceito do
  // WhatsApp (windowExpiresAt é nulo nesses canais, então windowOpen seria sempre
  // falso e bloquearia todo anexo); e o provider do WhatsApp não atende esses
  // canais. No DEV registra como enviado para exercitar o fluxo.
  if (conv.platform === "instagram" || conv.platform === "email") {
    // Integração desconectada = o anexo não tem como sair: registra falha honesta,
    // como o texto (sendMessage), em vez de marcar "enviado".
    const connected = await extraChannelConnected(user.companyId, conv.platform);
    await db.insert(waMessages).values({
      companyId: user.companyId,
      conversationId,
      channelId: null,
      direction: "out",
      senderUserId: user.id,
      kind: media.kind,
      body: caption || "",
      mediaUrl,
      mediaType: media.mimeType,
      fileName,
      status: connected ? "sent" : "failed",
      statusDetail: connected ? null : extraChannelOfflineLabel(conv.platform),
    });
    await db.update(waConversations).set({ lastMessageAt: new Date(), unread: false }).where(eq(waConversations.id, conversationId));
    revalidatePath("/mensagens");
    return connected ? { ok: true } : { ok: false, reason: "offline", detail: extraChannelOfflineLabel(conv.platform) };
  }

  // WhatsApp: fora da janela de 24h, só um modelo aprovado reabre a conversa.
  if (!windowOpen(conv.windowExpiresAt)) return { ok: false, reason: "window" };

  const channel = await channelForConversation(user, conv.channelId);
  const result = channel
    ? await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: conv.phone ?? "", kind: "media", mediaUrl, mediaType: media.mimeType, fileName })
    : ({ ok: false, error: "Nenhum número de WhatsApp conectado." } as const);

  await db.insert(waMessages).values({
    companyId: user.companyId,
    conversationId,
    channelId: channel?.id ?? null,
    direction: "out",
    senderUserId: user.id,
    kind: media.kind,
    body: caption || "",
    mediaUrl,
    mediaType: media.mimeType,
    fileName,
    providerMessageId: result.ok ? result.providerMessageId : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? null : result.error,
  });
  await db
    .update(waConversations)
    .set({ lastMessageAt: new Date(), unread: false, channelId: channel?.id ?? conv.channelId })
    .where(eq(waConversations.id, conversationId));
  revalidatePath("/mensagens");
  if (result.ok) return { ok: true };
  return channel ? { ok: false, reason: "provider", detail: result.error } : { ok: false, reason: "nochannel", detail: result.error };
}

// Envia um modelo aprovado (§1.5/§1.6). É o único envio permitido fora da janela
// de 24h: reabre a conversa de forma válida pela Meta. A resposta do contato é
// que reabre a janela para texto livre.
export async function sendTemplate(formData: FormData): Promise<SendResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const templateId = String(formData.get("templateId") ?? "");
  if (!conversationId || !templateId) return { ok: false, reason: "gone" };

  const rows = await db
    .select({ id: waConversations.id, phone: waConversations.phone, channelId: waConversations.channelId, consent: patients.consentStatus })
    .from(waConversations)
    .leftJoin(patients, eq(waConversations.patientId, patients.id))
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .limit(1);
  if (!rows[0]) return { ok: false, reason: "gone" };
  const conv = rows[0];
  if (conv.consent === "withdrawn") return { ok: false, reason: "consent" };

  const tpl = await db
    .select({ id: whatsappTemplates.id, name: whatsappTemplates.name, bodyText: whatsappTemplates.bodyText, status: whatsappTemplates.status })
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.id, templateId), eq(whatsappTemplates.companyId, user.companyId)))
    .limit(1);
  if (!tpl[0] || tpl[0].status !== "approved") return { ok: false, reason: "template" };

  const channel = await channelForConversation(user, conv.channelId);
  const result = channel
    ? await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: conv.phone ?? "", kind: "template", templateName: tpl[0].name })
    : ({ ok: false, error: "Nenhum número de WhatsApp conectado." } as const);

  await db.insert(waMessages).values({
    companyId: user.companyId,
    conversationId,
    channelId: channel?.id ?? null,
    direction: "out",
    senderUserId: user.id,
    kind: "text",
    body: tpl[0].bodyText,
    providerMessageId: result.ok ? result.providerMessageId : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? null : result.error,
  });
  await db
    .update(waConversations)
    .set({ lastMessageAt: new Date(), unread: false, channelId: channel?.id ?? conv.channelId })
    .where(eq(waConversations.id, conversationId));
  revalidatePath("/mensagens");
  if (result.ok) return { ok: true };
  return channel ? { ok: false, reason: "provider", detail: result.error } : { ok: false, reason: "nochannel", detail: result.error };
}

// Reenvia uma mensagem de saída que falhou (§1.8). Mantém a mesma bolha,
// atualizando o status para enviado quando o provedor aceita.
export type RetryResult =
  | { ok: true }
  | { ok: false; reason: "gone" | "consent" | "window" | "nochannel" | "provider" | "error"; detail?: string };

export async function retryMessage(formData: FormData): Promise<RetryResult> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const messageId = String(formData.get("messageId") ?? "");
  if (!messageId) return { ok: false, reason: "gone" };

  const rows = await db
    .select({
      id: waMessages.id,
      body: waMessages.body,
      kind: waMessages.kind,
      conversationId: waMessages.conversationId,
      status: waMessages.status,
      direction: waMessages.direction,
      phone: waConversations.phone,
      platform: waConversations.platform,
      windowExpiresAt: waConversations.windowExpiresAt,
      convChannelId: waConversations.channelId,
      consent: patients.consentStatus,
    })
    .from(waMessages)
    .innerJoin(waConversations, eq(waMessages.conversationId, waConversations.id))
    .leftJoin(patients, eq(waConversations.patientId, patients.id))
    .where(
      and(
        eq(waMessages.id, messageId),
        tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      ),
    )
    .limit(1);
  const m = rows[0];
  if (!m || m.direction !== "out" || m.status !== "failed") return { ok: false, reason: "gone" };
  if (m.consent === "withdrawn") return { ok: false, reason: "consent" };
  // Espelha o guard de sendMessage (§1.5): fora da janela de 24h do WhatsApp, texto
  // livre é recusado pela Meta — só um modelo aprovado reabre a conversa. Um texto
  // que falhou (ex.: "sem número conectado") e é reenviado DEPOIS que a janela fechou
  // só falharia de novo no provedor (ou, pior, "enviaria" no sandbox algo que a Meta
  // real recusa). Bloqueia o reenvio de texto com a janela fechada; a reabertura é via
  // sendTemplate. Instagram/e-mail não usam a janela do WhatsApp (windowExpiresAt nulo),
  // então ficam de fora deste bloqueio.
  if (m.kind === "text" && m.platform !== "instagram" && m.platform !== "email" && !windowOpen(m.windowExpiresAt)) return { ok: false, reason: "window" };

  const channel = await channelForConversation(user, m.convChannelId);
  if (!channel) return { ok: false, reason: "nochannel" }; // segue falho; sem número não há como reenviar

  // Claim atômico do reenvio: só quem vencer a transição 'failed'→'queued'
  // chama o provedor. Sem isso, dois cliques concorrentes em "Reenviar" (ou um
  // provedor lento) passariam ambos pela checagem status==='failed' acima e
  // reenviariam a mesma mensagem — o paciente receberia duas vezes.
  const claimed = await db
    .update(waMessages)
    .set({ status: "queued", statusDetail: null })
    .where(and(eq(waMessages.id, m.id), eq(waMessages.status, "failed")))
    .returning({ id: waMessages.id });
  if (claimed.length === 0) return { ok: true }; // outro reenvio já venceu

  try {
    const result = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: m.phone ?? "", kind: "text", body: m.body });
    await db
      .update(waMessages)
      .set({
        channelId: channel.id,
        providerMessageId: result.ok ? result.providerMessageId : null,
        status: result.ok ? "sent" : "failed",
        statusDetail: result.ok ? null : result.error,
      })
      .where(eq(waMessages.id, m.id));
    if (result.ok) {
      await db.update(waConversations).set({ channelId: channel.id }).where(eq(waConversations.id, m.conversationId));
    }
    revalidatePath("/mensagens");
    return result.ok ? { ok: true } : { ok: false, reason: "provider", detail: result.error };
  } catch (e) {
    // Nunca deixa a mensagem presa em 'queued': devolve a 'failed' para seguir reenviável.
    const detail = e instanceof Error ? e.message : "Erro ao reenviar.";
    await db
      .update(waMessages)
      .set({ status: "failed", statusDetail: detail })
      .where(and(eq(waMessages.id, m.id), eq(waMessages.status, "queued")));
    revalidatePath("/mensagens");
    return { ok: false, reason: "error", detail };
  }
}

export async function markRead(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  if (!conversationId) return;
  await db
    .update(waConversations)
    .set({ unread: false })
    .where(
      and(
        eq(waConversations.id, conversationId),
        tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      ),
    );
  revalidatePath("/mensagens");
}

// Agenda uma mensagem para enviar depois (spec §2b). Reaproveita a fila de
// automação (automation_jobs, kind "message.scheduled"): o tick do motor dispara
// no horário e, no disparo, respeita opt-out e a janela de 24h. Pode ser
// cancelada antes de disparar. Só quem tem inbox.view, e a conversa precisa ser
// do inquilino.
const MAX_SCHEDULE_DAYS = 60;
export async function scheduleMessage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  const runAtRaw = String(formData.get("runAt") ?? "").trim();
  if (!conversationId || !body || !runAtRaw) redirect(`/mensagens?c=${conversationId}&err=agendar`);

  const [conv] = await db
    .select({ id: waConversations.id, clinicId: waConversations.clinicId })
    .from(waConversations)
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .limit(1);
  if (!conv) redirect("/mensagens");

  // O <input datetime-local> manda "YYYY-MM-DDTHH:MM" sem fuso: interpreta no
  // fuso da clínica (Brasília). Sem isto o servidor (UTC) trataria "14:00" como
  // 14:00Z = 11:00 BRT e a mensagem sairia 3h antes do escolhido.
  const runAt = parseSaoPauloLocal(runAtRaw);
  const now = Date.now();
  // Precisa ser no futuro e no máximo 60 dias à frente.
  if (!runAt || runAt.getTime() <= now || runAt.getTime() > now + MAX_SCHEDULE_DAYS * 24 * 3600 * 1000) {
    redirect(`/mensagens?c=${conversationId}&err=agendar`);
  }

  await db.insert(automationJobs).values({
    companyId: user.companyId,
    clinicId: conv.clinicId,
    kind: "message.scheduled",
    runAt,
    dedupeKey: `msgsched:${conversationId}:${now}:${Math.random().toString(36).slice(2, 8)}`,
    refType: "wa_conversation",
    refId: conversationId,
    payload: { body, scheduledBy: user.id, scheduledByName: user.name },
  });
  await logAudit(user, { action: "message.scheduled", targetType: "wa_conversation", targetId: conversationId, detail: `Agendou uma mensagem para ${runAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.` });
  revalidatePath("/mensagens");
  redirect(`/mensagens?c=${conversationId}&saved=agendada`);
}

// Edita uma mensagem agendada ainda pendente (spec §2b): muda o texto e/ou o
// horário sem perder o lugar na fila. Mesmas regras de scheduleMessage (futuro,
// ≤60 dias, escopo do inquilino, só se pendente); preserva quem agendou.
export async function editScheduledMessage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const id = String(formData.get("id") ?? "");
  const conversationId = String(formData.get("conversationId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  const runAtRaw = String(formData.get("runAt") ?? "").trim();
  if (!id || !conversationId || !body || !runAtRaw) redirect(`/mensagens?c=${conversationId}&err=agendar`);

  const [job] = await db
    .select({ id: automationJobs.id, payload: automationJobs.payload })
    .from(automationJobs)
    .where(
      and(
        eq(automationJobs.id, id),
        eq(automationJobs.companyId, user.companyId),
        eq(automationJobs.kind, "message.scheduled"),
        eq(automationJobs.status, "pending"),
        eq(automationJobs.refId, conversationId),
      ),
    )
    .limit(1);
  if (!job) redirect(`/mensagens?c=${conversationId}&err=agendar`);

  // Mesma interpretação em fuso de Brasília do datetime-local (ver scheduleMessage).
  const runAt = parseSaoPauloLocal(runAtRaw);
  const now = Date.now();
  if (!runAt || runAt.getTime() <= now || runAt.getTime() > now + MAX_SCHEDULE_DAYS * 24 * 3600 * 1000) {
    redirect(`/mensagens?c=${conversationId}&err=agendar`);
  }

  const prev = (job.payload ?? {}) as Record<string, unknown>;
  // Reafirma status 'pending' na própria escrita (não só no SELECT acima): entre o
  // SELECT e este UPDATE o tick do motor pode reivindicar e DISPARAR o job (status
  // vira 'done'/'skipped', o motor usa o corpo já capturado). Sem este gate, a edição
  // reescreveria runAt/corpo num job já enviado e ainda redirecionaria "reagendada" —
  // alegando um reagendamento que não aconteceu (regra dura) e corrompendo o histórico.
  // Espelha o gate de cancelScheduledMessage. 0 linhas = já disparou/cancelou: err.
  const edited = await db
    .update(automationJobs)
    .set({ runAt, payload: { ...prev, body } })
    .where(
      and(
        eq(automationJobs.id, id),
        eq(automationJobs.companyId, user.companyId),
        eq(automationJobs.kind, "message.scheduled"),
        eq(automationJobs.status, "pending"),
      ),
    )
    .returning({ id: automationJobs.id });
  if (edited.length === 0) redirect(`/mensagens?c=${conversationId}&err=agendar`);
  await logAudit(user, { action: "message.scheduled.edit", targetType: "wa_conversation", targetId: conversationId, detail: `Editou uma mensagem agendada para ${runAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}.` });
  revalidatePath("/mensagens");
  redirect(`/mensagens?c=${conversationId}&saved=reagendada`);
}

// Cancela uma mensagem agendada ainda pendente (spec §2b "cancelar antes de
// disparar"). Remove o trabalho da fila; só do próprio inquilino e só se pendente.
export async function cancelScheduledMessage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const id = String(formData.get("id") ?? "");
  const conversationId = String(formData.get("conversationId") ?? "");
  if (!id) return;
  // DELETE condicionado via RETURNING: sem ele, cancelar um job que o tick do motor
  // JÁ disparou (status != 'pending', 0 linhas) — ou um duplo-clique — ainda gravava
  // "Cancelou uma mensagem agendada", alegando um cancelamento que não aconteceu (a
  // mensagem pode ter saído). Só o cancelamento real audita (espelha editScheduledMessage).
  const removed = await db
    .delete(automationJobs)
    .where(
      and(
        eq(automationJobs.id, id),
        eq(automationJobs.companyId, user.companyId),
        eq(automationJobs.kind, "message.scheduled"),
        eq(automationJobs.status, "pending"),
      ),
    )
    .returning({ id: automationJobs.id });
  if (removed.length === 0) {
    revalidatePath("/mensagens");
    return;
  }
  await logAudit(user, { action: "message.scheduled.cancel", targetType: "wa_conversation", targetId: conversationId, detail: "Cancelou uma mensagem agendada." });
  revalidatePath("/mensagens");
}
