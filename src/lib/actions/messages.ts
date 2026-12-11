"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { waConversations, waMessages, patients, whatsappTemplates } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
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

export async function sendMessage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  if (!conversationId || !body) return;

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
  if (!rows[0]) return;
  const conv = rows[0];
  // Consentimento LGPD retirado: envio ao paciente bloqueado (spec 5.3 / 6.1).
  if (conv.consent === "withdrawn") return;

  // Canais extras (Fase 7 §1.1 Instagram, §1.2 e-mail): a resposta sai pela API do
  // canal (Graph API do Instagram, ou a conta Google da clínica no e-mail), não
  // pelo WhatsApp. No DEV (sandbox) a saída é registrada como enviada para
  // exercitar o fluxo; o envio real depende das credenciais da Meta/Google.
  if (conv.platform === "instagram" || conv.platform === "email") {
    await db.insert(waMessages).values({
      companyId: user.companyId,
      conversationId,
      channelId: null,
      direction: "out",
      senderUserId: user.id,
      kind: "text",
      body,
      status: "sent",
    });
    await db.update(waConversations).set({ lastMessageAt: new Date(), unread: false }).where(eq(waConversations.id, conversationId));
    revalidatePath("/mensagens");
    return;
  }

  // Fora da janela de 24h (§1.5): texto livre é bloqueado; só um modelo aprovado
  // reabre a conversa (via sendTemplate). A UI já esconde o campo nesse estado.
  if (!windowOpen(conv.windowExpiresAt)) return;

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
    return;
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
}

// Envia mídia ou documento (§1.7). O arquivo é guardado por inquilino (referência
// com o companyId no caminho; os bytes ficam a cargo do módulo de arquivos, como
// no resto do app). Exige a janela de 24h aberta, como qualquer envio livre.
export async function sendMedia(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const fileName = String(formData.get("fileName") ?? "").trim();
  const caption = String(formData.get("caption") ?? "").trim();
  const sizeKb = Number(formData.get("sizeKb") ?? 0) || 0;
  if (!conversationId || !fileName) return;

  const media = waMediaFor(fileName);
  if (!media) return; // tipo não suportado
  if (sizeKb > MAX_MEDIA_KB) return; // acima de 20 MB

  const rows = await db
    .select({ id: waConversations.id, phone: waConversations.phone, channelId: waConversations.channelId, windowExpiresAt: waConversations.windowExpiresAt, consent: patients.consentStatus })
    .from(waConversations)
    .leftJoin(patients, eq(waConversations.patientId, patients.id))
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .limit(1);
  if (!rows[0]) return;
  const conv = rows[0];
  if (conv.consent === "withdrawn") return;
  if (!windowOpen(conv.windowExpiresAt)) return;

  const channel = await channelForConversation(user, conv.channelId);
  const mediaUrl = tenantMediaPath(user.companyId, randomUUID(), fileName);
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
}

// Envia um modelo aprovado (§1.5/§1.6). É o único envio permitido fora da janela
// de 24h: reabre a conversa de forma válida pela Meta. A resposta do contato é
// que reabre a janela para texto livre.
export async function sendTemplate(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const templateId = String(formData.get("templateId") ?? "");
  if (!conversationId || !templateId) return;

  const rows = await db
    .select({ id: waConversations.id, phone: waConversations.phone, channelId: waConversations.channelId, consent: patients.consentStatus })
    .from(waConversations)
    .leftJoin(patients, eq(waConversations.patientId, patients.id))
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .limit(1);
  if (!rows[0]) return;
  const conv = rows[0];
  if (conv.consent === "withdrawn") return;

  const tpl = await db
    .select({ id: whatsappTemplates.id, name: whatsappTemplates.name, bodyText: whatsappTemplates.bodyText, status: whatsappTemplates.status })
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.id, templateId), eq(whatsappTemplates.companyId, user.companyId)))
    .limit(1);
  if (!tpl[0] || tpl[0].status !== "approved") return;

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
}

// Reenvia uma mensagem de saída que falhou (§1.8). Mantém a mesma bolha,
// atualizando o status para enviado quando o provedor aceita.
export async function retryMessage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const messageId = String(formData.get("messageId") ?? "");
  if (!messageId) return;

  const rows = await db
    .select({
      id: waMessages.id,
      body: waMessages.body,
      kind: waMessages.kind,
      conversationId: waMessages.conversationId,
      status: waMessages.status,
      direction: waMessages.direction,
      phone: waConversations.phone,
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
  if (!m || m.direction !== "out" || m.status !== "failed") return;
  if (m.consent === "withdrawn") return;

  const channel = await channelForConversation(user, m.convChannelId);
  if (!channel) return; // segue falho; sem número não há como reenviar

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
