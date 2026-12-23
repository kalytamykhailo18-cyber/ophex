import "server-only";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { whatsappChannels, waConversations, waMessages, patients, clinics } from "@/db/schema";
import { resolveInboundAssignment } from "@/lib/assignment-server";

// Recebe os webhooks da WhatsApp Cloud API (Meta). No modo sandbox, o mesmo
// formato é postado por um endpoint de teste no DEV; no modo live, é a Meta quem
// chama. Aqui a carga é traduzida para conversas e mensagens do inbox.

export type WebhookChannel = typeof whatsappChannels.$inferSelect;

const digits = (s: string | null | undefined) => (s ?? "").replace(/\D+/g, "");
const last8 = (s: string) => digits(s).slice(-8);

export async function resolveWebhookChannel(channelId: string): Promise<WebhookChannel | null> {
  if (!channelId) return null;
  const rows = await db.select().from(whatsappChannels).where(eq(whatsappChannels.id, channelId)).limit(1);
  return rows[0] ?? null;
}

// Handshake de verificação do webhook (GET). A Meta envia hub.verify_token; só
// confirma se bate com o token gerado quando o número foi conectado.
export function verifyHandshake(
  channel: WebhookChannel,
  mode: string | null,
  token: string | null,
  challenge: string | null,
): string | null {
  if (mode === "subscribe" && token && channel.verifyToken && token === channel.verifyToken) {
    return challenge ?? "";
  }
  return null;
}

async function clinicForChannel(channel: WebhookChannel): Promise<string> {
  if (channel.clinicId) return channel.clinicId;
  const rows = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(eq(clinics.companyId, channel.companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);
  if (!rows[0]) throw new Error("Empresa sem clínica para vincular a conversa.");
  return rows[0].id;
}

// Acha o contato (paciente) da empresa cujo telefone bate pelos últimos 8 dígitos.
async function matchPatient(companyId: string, phone: string) {
  const want = last8(phone);
  if (want.length < 6) return null;
  const rows = await db
    .select({ id: patients.id, name: patients.name, phone: patients.phone })
    .from(patients)
    .where(and(eq(patients.companyId, companyId), isNotNull(patients.phone)));
  return rows.find((p) => last8(p.phone ?? "") === want) ?? null;
}

type MediaKind = "text" | "image" | "audio" | "document";

type MetaMessage = {
  from?: string;
  id?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; mime_type?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  document?: { id?: string; mime_type?: string; filename?: string; caption?: string };
};
type MetaStatus = { id?: string; status?: string; errors?: { title?: string; message?: string }[] };
type MetaValue = {
  contacts?: { profile?: { name?: string }; wa_id?: string }[];
  messages?: MetaMessage[];
  statuses?: MetaStatus[];
};
type MetaPayload = { entry?: { changes?: { value?: MetaValue }[] }[] };

function describe(m: MetaMessage): { kind: MediaKind; body: string; mediaType: string | null; fileName: string | null } {
  switch (m.type) {
    case "image":
      return { kind: "image", body: m.image?.caption?.trim() || "[imagem]", mediaType: m.image?.mime_type ?? "image/jpeg", fileName: null };
    case "audio":
      return { kind: "audio", body: "[áudio]", mediaType: m.audio?.mime_type ?? "audio/ogg", fileName: null };
    case "document":
      return { kind: "document", body: m.document?.caption?.trim() || m.document?.filename || "[documento]", mediaType: m.document?.mime_type ?? "application/octet-stream", fileName: m.document?.filename ?? null };
    default:
      return { kind: "text", body: m.text?.body?.trim() || "", mediaType: null, fileName: null };
  }
}

// Processa uma carga de webhook: cria/atualiza conversas a partir de mensagens
// recebidas e aplica recibos de entrega (sent/delivered/read/failed).
export async function handleWebhookPayload(channel: WebhookChannel, payload: MetaPayload): Promise<{ messages: number; statuses: number }> {
  let messages = 0;
  let statuses = 0;
  const clinicId = await clinicForChannel(channel);
  // Dados de horário comercial da clínica (para o roteamento por número, §4.5).
  const clinicRows = await db
    .select({ businessHours: clinics.businessHours, timezone: clinics.timezone })
    .from(clinics)
    .where(eq(clinics.id, clinicId))
    .limit(1);
  const clinicInfo = clinicRows[0] ? { businessHours: clinicRows[0].businessHours ?? null, timezone: clinicRows[0].timezone } : null;

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};

      // --- Mensagens recebidas ------------------------------------------
      for (const m of value.messages ?? []) {
        const from = digits(m.from);
        if (!from) continue;
        const profileName = value.contacts?.find((c) => digits(c.wa_id) === from)?.profile?.name;
        const info = describe(m);

        // Conversa existente (mesma empresa + telefone) ou nova.
        const existing = await db
          .select()
          .from(waConversations)
          .where(and(eq(waConversations.companyId, channel.companyId), eq(waConversations.phone, from)))
          .limit(1);

        let conversationId: string;
        let convPatientId: string | null;
        let convContactName: string;
        let isNewConversation = false;
        // Paciente "de retorno" = contato que já existia (casado por telefone),
        // mesmo que esta seja a primeira conversa no WhatsApp (§4.3).
        let convReturning = false;
        // Atendimento humano assumido (§6.3): se true, a IA não responde.
        let convAiPaused = false;
        const now = new Date();
        const windowExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

        if (existing[0]) {
          conversationId = existing[0].id;
          convPatientId = existing[0].patientId;
          convContactName = existing[0].contactName;
          convReturning = true;
          convAiPaused = existing[0].aiPaused ?? false;
          await db
            .update(waConversations)
            .set({ lastMessageAt: now, unread: true, status: "open", windowExpiresAt, channelId: existing[0].channelId ?? channel.id, snoozedUntil: null })
            .where(eq(waConversations.id, conversationId));
        } else {
          // Contato (§5.1/§5.4): casa pelo telefone com um paciente existente ou,
          // se não houver, cria um contato (lead) — sem duplicar.
          const pat = await matchPatient(channel.companyId, from);
          let patientId = pat?.id ?? null;
          convReturning = !!pat;
          const contactName = pat?.name ?? profileName?.trim() ?? from;
          if (!patientId) {
            const [createdPatient] = await db
              .insert(patients)
              .values({ companyId: channel.companyId, clinicId, name: contactName, phone: from, stage: "lead", source: "WhatsApp" })
              .returning({ id: patients.id });
            patientId = createdPatient.id;
          }
          // Roteamento (§4.3/§4.4/§4.5): setor do número conforme o horário e a
          // regra de distribuição da empresa escolhem o responsável inicial.
          const routed = await resolveInboundAssignment(
            channel.companyId,
            clinicInfo,
            { businessTeamId: channel.businessTeamId, afterTeamId: channel.afterTeamId },
          );
          const [conv] = await db
            .insert(waConversations)
            .values({
              companyId: channel.companyId,
              clinicId,
              channelId: channel.id,
              patientId,
              contactName,
              phone: from,
              assigneeId: routed.assigneeId,
              assignedTeamId: routed.assignedTeamId,
              lastMessageAt: now,
              unread: true,
              windowExpiresAt,
            })
            .returning({ id: waConversations.id });
          conversationId = conv.id;
          convPatientId = patientId;
          convContactName = contactName;
          isNewConversation = true;
        }

        await db.insert(waMessages).values({
          companyId: channel.companyId,
          conversationId,
          channelId: channel.id,
          direction: "in",
          kind: info.kind,
          body: info.body,
          mediaUrl: null,
          mediaType: info.mediaType,
          fileName: info.fileName,
          providerMessageId: m.id ?? null,
          status: "delivered",
        });
        messages++;

        // Confirmação com um toque do lembrete (§5 §2.2): uma resposta curta
        // SIM/REAGENDAR/CANCELAR a um lembrete que enviamos aplica a transição
        // real na consulta — determinística, independente do add-on de IA. Só
        // age quando havia um lembrete pendente para o paciente; senão, segue o
        // fluxo normal (IA/fila humana). Best-effort: nunca derruba o inbox.
        // Campanhas (§5.4/§5.5): opt-out por palavra-chave retira o consentimento e
        // encerra o fluxo; uma resposta comum marca o destinatário como "respondeu"
        // (sem interromper). Best-effort: nunca derruba o inbox.
        let campaignHandled = false;
        if (info.kind === "text" && info.body && convPatientId) {
          try {
            const { handleCampaignReply } = await import("@/lib/automation/campaign-inbound");
            const cr = await handleCampaignReply(channel, { conversationId, patientId: convPatientId, phone: from, text: info.body });
            campaignHandled = cr.handled;
          } catch {
            // silencioso.
          }
        }

        let reminderHandled = false;
        if (!campaignHandled && info.kind === "text" && info.body && convPatientId) {
          try {
            const { handleReminderReply } = await import("@/lib/automation/reminder-reply");
            const rr = await handleReminderReply(channel, { conversationId, patientId: convPatientId, phone: from, text: info.body });
            reminderHandled = rr.handled;
          } catch {
            // silencioso: a confirmação é um extra; o atendimento normal continua.
          }
        }

        // Runtime de IA (§11.3/§11.6): se o canal estiver em modo "ai_agent" com
        // um agente publicado, a assistente responde e pode executar ferramentas
        // reais. Best-effort: uma falha aqui nunca derruba a entrada do inbox.
        if (!campaignHandled && !reminderHandled && info.kind === "text" && info.body && convPatientId && !convAiPaused) {
          try {
            const agentCtx = {
              conversationId,
              patientId: convPatientId,
              patientName: convContactName,
              phone: from,
              clinicId,
              text: info.body,
              isNewConversation,
              returning: convReturning,
              clinicInfo,
            };
            const { runInboundAgent } = await import("@/lib/ai/runtime");
            const r = await runInboundAgent(channel, agentCtx);
            // Canal em modo chatbot de menu (§7.3): roda o fluxo fixo.
            if (!r.handled) {
              const { runMenuChatbot } = await import("@/lib/ai/chatbot-runtime");
              await runMenuChatbot(channel, agentCtx);
            }
          } catch {
            // silencioso: o atendimento humano continua disponível na conversa.
          }
        }
      }

      // --- Recibos de entrega -------------------------------------------
      for (const s of value.statuses ?? []) {
        if (!s.id || !s.status) continue;
        const status = ["sent", "delivered", "read", "failed"].includes(s.status) ? s.status : null;
        if (!status) continue;
        const detail = status === "failed" ? s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? "Falha na entrega." : null;
        await db
          .update(waMessages)
          .set({ status: status as "sent" | "delivered" | "read" | "failed", statusDetail: detail })
          .where(and(eq(waMessages.companyId, channel.companyId), eq(waMessages.providerMessageId, s.id)));
        statuses++;
      }
    }
  }

  return { messages, statuses };
}
