// Fase 5 §5.4/§5.5 — Tratamento de respostas a campanhas na entrada do WhatsApp.
// §5.5 opt-out: uma palavra-chave de saída (SAIR/PARAR/DESCADASTRAR/STOP) retira
//   o consentimento do contato (consentStatus=withdrawn), que passa a ser sempre
//   excluído de disparos futuros, e devolve uma confirmação. Determinístico,
//   independente do add-on de IA.
// §5.4 rastreio de resposta: se o contato tinha uma mensagem de campanha enviada
//   há pouco, marca aquele destinatário como "respondeu" (a conversa já cai no
//   inbox pelo fluxo normal de entrada).
import { and, eq, gte, desc, inArray, ne } from "drizzle-orm";
import { db } from "@/db";
import { patients, waMessages, waConversations, campaignRecipients, whatsappChannels } from "@/db/schema";
import { providerSend } from "@/lib/whatsapp/provider";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";

// Mensagens de descadastro (forma normalizada, sem acento). Não inclui "CANCELAR"
// (essa é a palavra de cancelamento de consulta, tratada pelo fluxo de lembrete)
// para não confundir. O casamento é pela MENSAGEM INTEIRA normalizada (não por
// substring), então "não quero parar o tratamento" nunca dispara opt-out.
const OPT_OUT = new Set(["sair", "parar", "pare", "descadastrar", "remover", "stop", "cancelar inscricao"]);

// Normaliza para o casamento do opt-out: minúsculas, sem acento e sem pontuação
// nas bordas. É um direito legal do titular — "Sair!", "PARAR.", "stop," e
// "inscrição" (com acento) precisam valer, sem exigir a forma exata. Mantém o
// espaço interno (para "cancelar inscricao").
function normOptOut(raw: string): string {
  return (raw || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

export async function handleCampaignReply(
  channel: typeof whatsappChannels.$inferSelect,
  ctx: { conversationId: string; patientId: string; phone: string; text: string },
): Promise<{ handled: boolean; optedOut: boolean }> {
  // §5.5 — opt-out (casamento tolerante a pontuação/acento, mensagem inteira).
  if (OPT_OUT.has(normOptOut(ctx.text))) {
    const now = new Date();
    // Retirada de consentimento espelha o caminho manual (setConsentFromLgpd):
    // além do status, grava consentAt=agora (o MOMENTO legal da retirada, antes
    // ficava apontando a data da concessão anterior) e limpa consentPurpose (a
    // finalidade só vale enquanto há consentimento). Condicionado a NÃO estar já
    // descadastrado (RETURNING) para não repetir o bump/auditoria num STOP repetido.
    const changed = await db
      .update(patients)
      .set({ consentStatus: "withdrawn", consentPurpose: null, consentAt: now })
      .where(and(eq(patients.id, ctx.patientId), eq(patients.companyId, channel.companyId), ne(patients.consentStatus, "withdrawn")))
      .returning({ name: patients.name, clinicId: patients.clinicId });
    // Encerra qualquer destinatário de campanha ainda em fila para este contato.
    await db
      .update(campaignRecipients)
      .set({ status: "skipped", skipReason: "descadastrado" })
      .where(and(eq(campaignRecipients.companyId, channel.companyId), eq(campaignRecipients.patientId, ctx.patientId), eq(campaignRecipients.status, "queued")));
    // Rastro da retirada (só na mudança real): sem isto, um opt-out por mensagem
    // não deixava evento no 360 nem registro na auditoria — a retirada de
    // consentimento é um ato legalmente relevante e precisa ser rastreável como a
    // retirada manual (spec 14.14 "tudo auditado"). Ator de sistema (sem usuário).
    if (changed[0]) {
      await logContactEvent({
        companyId: channel.companyId,
        clinicId: changed[0].clinicId,
        patientId: ctx.patientId,
        actor: { id: null, name: "Descadastro por mensagem" },
        kind: "lifecycle",
        detail: "Consentimento LGPD retirado (opt-out por mensagem de campanha).",
      });
      await logAudit(
        { id: null, name: "Descadastro por mensagem", companyId: channel.companyId },
        { action: "lgpd.consent", targetType: "patient", targetId: ctx.patientId, targetLabel: changed[0].name, detail: `Retirou o consentimento de ${changed[0].name} (opt-out por mensagem de campanha).` },
      );
    }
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
