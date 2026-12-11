// Fase 5 §5.4/§5.5 — Tratamento de respostas a campanhas na entrada do WhatsApp.
// §5.5 opt-out: uma palavra-chave de saída (SAIR/PARAR/DESCADASTRAR/STOP) retira
//   o consentimento do contato (consentStatus=withdrawn), que passa a ser sempre
//   excluído de disparos futuros, e devolve uma confirmação. Determinístico,
//   independente do add-on de IA.
// §5.4 rastreio de resposta: se o contato tinha uma mensagem de campanha enviada
//   há pouco, marca aquele destinatário como "respondeu" (a conversa já cai no
//   inbox pelo fluxo normal de entrada).
import { and, eq, gte, desc, inArray } from "drizzle-orm";
import { db } from "@/db";
import { patients, waMessages, waConversations, campaignRecipients, whatsappChannels } from "@/db/schema";
import { providerSend } from "@/lib/whatsapp/provider";

// Mensagens EXATAS de descadastro. Não inclui "CANCELAR" (essa é a palavra de
// cancelamento de consulta, tratada pelo fluxo de lembrete) para não confundir.
const OPT_OUT = new Set(["sair", "parar", "pare", "descadastrar", "remover", "stop", "cancelar inscricao", "cancelar inscrição"]);

export async function handleCampaignReply(
  channel: typeof whatsappChannels.$inferSelect,
  ctx: { conversationId: string; patientId: string; phone: string; text: string },
): Promise<{ handled: boolean; optedOut: boolean }> {
  const text = (ctx.text || "").trim().toLowerCase();

  // §5.5 — opt-out.
  if (OPT_OUT.has(text)) {
    await db
      .update(patients)
      .set({ consentStatus: "withdrawn" })
      .where(and(eq(patients.id, ctx.patientId), eq(patients.companyId, channel.companyId)));
    // Encerra qualquer destinatário de campanha ainda em fila para este contato.
    await db
      .update(campaignRecipients)
      .set({ status: "skipped", skipReason: "descadastrado" })
      .where(and(eq(campaignRecipients.companyId, channel.companyId), eq(campaignRecipients.patientId, ctx.patientId), eq(campaignRecipients.status, "queued")));
    const body = "Tudo certo. Você não receberá mais mensagens de campanha. Se precisar de atendimento, é só escrever por aqui.";
    const result = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: ctx.phone, kind: "text", body });
    await db.insert(waMessages).values({
      companyId: channel.companyId,
      conversationId: ctx.conversationId,
      channelId: channel.id,
      direction: "out",
      kind: "text",
      body,
      providerMessageId: result.ok ? result.providerMessageId : null,
      status: result.ok ? "sent" : "failed",
      statusDetail: result.ok ? "Descadastro de campanha" : result.error,
    });
    await db.update(waConversations).set({ lastMessageAt: new Date(), channelId: channel.id }).where(eq(waConversations.id, ctx.conversationId));
    return { handled: true, optedOut: true };
  }

  // §5.4 — rastreio de resposta: marca como "respondeu" a campanha mais recente
  // que enviamos a este contato nos últimos 30 dias (se houver), sem interromper
  // o fluxo normal (a conversa segue para IA/fila humana).
  const floor = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const [rec] = await db
    .select({ id: campaignRecipients.id })
    .from(campaignRecipients)
    .where(
      and(
        eq(campaignRecipients.companyId, channel.companyId),
        eq(campaignRecipients.patientId, ctx.patientId),
        inArray(campaignRecipients.status, ["sent", "delivered"]),
        gte(campaignRecipients.sentAt, floor),
      ),
    )
    .orderBy(desc(campaignRecipients.sentAt))
    .limit(1);
  if (rec) {
    await db.update(campaignRecipients).set({ status: "replied", repliedAt: new Date() }).where(eq(campaignRecipients.id, rec.id));
  }

  return { handled: false, optedOut: false };
}
