import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { integrations, waConversations, waMessages, patients, clinics } from "@/db/schema";
import { resolveInboundAssignment } from "@/lib/assignment-server";
import { emitNotification, notifyNewInboundMessage } from "@/lib/notify";
import { withContactLock } from "@/lib/inbox/contact-lock";

// Fase 7 §1.1 — Instagram Direct no mesmo inbox. A Meta chama
// /api/webhooks/instagram/<webhookToken> a cada DM recebido. No DEV (sandbox) o
// mesmo formato é postado por um endpoint de teste; no live é a Meta quem chama.
// A conexão vive em integrations (key "instagram"); o token identifica a empresa.

export type InstagramConnection = typeof integrations.$inferSelect;

// Resolve a conexão do Instagram pelo token do webhook. Só vale se a integração
// já foi conectada (token emitido) — "not_connected" nunca recebe.
export async function resolveInstagramConnection(token: string): Promise<InstagramConnection | null> {
  if (!token) return null;
  const rows = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.key, "instagram"), eq(integrations.webhookToken, token)))
    .limit(1);
  const row = rows[0];
  if (!row || row.status === "not_connected") return null;
  return row;
}

async function clinicForCompany(companyId: string, clinicId: string | null): Promise<string> {
  if (clinicId) return clinicId;
  const rows = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(eq(clinics.companyId, companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);
  if (!rows[0]) throw new Error("Empresa sem clínica para vincular a conversa.");
  return rows[0].id;
}

// Formato do webhook de mensagens da Meta (Instagram/Messenger): entry[].messaging[].
type IgMessaging = {
  sender?: { id?: string; username?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: { mid?: string; text?: string; attachments?: { type?: string }[] };
};
type IgPayload = { object?: string; entry?: { id?: string; messaging?: IgMessaging[] }[] };

function describe(m: IgMessaging["message"]): { kind: "text" | "image" | "audio" | "document"; body: string; mediaType: string | null } {
  const att = m?.attachments?.[0];
  if (att && att.type && att.type !== "text") {
    // Mapeia o tipo de anexo do Instagram ao tipo de mensagem do inbox. Antes todo
    // anexo virava "image" (um ternário morto image?"image":"image"), então um
    // áudio/vídeo/arquivo recebido por DM era gravado e renderizado como imagem no
    // inbox. O enum do inbox é text/image/audio/document (sem "video"): imagem fica
    // image, áudio fica audio, e vídeo/arquivo/qualquer outro cai em document.
    const kind = att.type === "image" ? "image" : att.type === "audio" ? "audio" : "document";
    // Um DM pode trazer anexo E legenda (texto). Preserva a legenda como corpo
    // (paridade com o inbound do WhatsApp, que usa caption||"[imagem]"); sem isto a
    // mensagem que o paciente escreveu junto da mídia ("é esse exame que preciso
    // agendar?") era descartada e o atendente via só "[image]". Sem legenda, mantém
    // o rótulo do tipo ([video], [file]...) para o atendente.
    const caption = (m?.text ?? "").trim();
    return { kind, body: caption || `[${att.type}]`, mediaType: null };
  }
  return { kind: "text", body: (m?.text ?? "").trim(), mediaType: null };
}

// Processa uma carga de webhook do Instagram: cada DM recebido cria ou continua
// uma conversa (platform="instagram") no mesmo inbox, amarrada a um contato.
export async function handleInstagramPayload(
  conn: InstagramConnection,
  payload: IgPayload,
): Promise<{ messages: number }> {
  let messages = 0;
  const clinicId = await clinicForCompany(conn.companyId, null);
  const clinicRows = await db
    .select({ businessHours: clinics.businessHours, timezone: clinics.timezone })
    .from(clinics)
    .where(eq(clinics.id, clinicId))
    .limit(1);
  const clinicInfo = clinicRows[0]
    ? { businessHours: clinicRows[0].businessHours ?? null, timezone: clinicRows[0].timezone }
    : null;

  for (const entry of payload.entry ?? []) {
    for (const ev of entry.messaging ?? []) {
      const from = (ev.sender?.id ?? "").trim();
      if (!from || !ev.message) continue;
      // Eco da própria página (mensagens que nós enviamos) chega com o sender = página.
      if (entry.id && from === entry.id) continue;
      const handle = ev.sender?.username?.trim();
      const info = describe(ev.message);
      const now = new Date();

      // Idempotência (webhook at-least-once): a Meta reentrega o mesmo evento em
      // retentativas; o mid da mensagem é único. Se já há uma mensagem de ENTRADA
      // com esse id nesta empresa, a reentrega é um no-op (não duplica o inbox).
      if (ev.message.mid) {
        const dup = await db
          .select({ id: waMessages.id })
          .from(waMessages)
          .where(and(eq(waMessages.companyId, conn.companyId), eq(waMessages.providerMessageId, ev.message.mid), eq(waMessages.direction, "in")))
          .limit(1);
        if (dup[0]) continue;
      }

      // Resolve a conversa + o lead sob o advisory lock por (empresa, externalId):
      // duas DMs concorrentes do MESMO contato novo não criam dois leads nem duas
      // conversas. Só o re-check + os inserts ficam no lock; a mensagem e o CAPI
      // (efeito externo) ficam fora.
      const resolved = await withContactLock(conn.companyId, `ig:${from}`, async (tx) => {
        const existing = await tx
          .select()
          .from(waConversations)
          .where(
            and(
              eq(waConversations.companyId, conn.companyId),
              eq(waConversations.platform, "instagram"),
              eq(waConversations.externalId, from),
            ),
          )
          .limit(1);
        if (existing[0]) {
          await tx
            .update(waConversations)
            .set({ lastMessageAt: now, unread: true, status: "open", snoozedUntil: null })
            .where(eq(waConversations.id, existing[0].id));
          return { conversationId: existing[0].id, isNew: false, patientId: existing[0].patientId, assigneeId: null as string | null, contactName: existing[0].contactName };
        }
        // Contato novo pelo Instagram = lead (sem duplicar). O vínculo a um
        // paciente já existente entre canais é tratado no §1.3.
        const contactName = handle ? `@${handle}` : `Instagram ${from.slice(-6)}`;
        const [createdPatient] = await tx
          .insert(patients)
          .values({ companyId: conn.companyId, clinicId, name: contactName, stage: "lead", source: "Instagram" })
          .returning({ id: patients.id });
        const routed = await resolveInboundAssignment(conn.companyId, clinicInfo, {
          businessTeamId: null,
          afterTeamId: null,
        }, tx);
        const [conv] = await tx
          .insert(waConversations)
          .values({
            companyId: conn.companyId,
            clinicId,
            platform: "instagram",
            externalId: from,
            channelId: null,
            patientId: createdPatient.id,
            contactName,
            phone: null,
            assigneeId: routed.assigneeId,
            assignedTeamId: routed.assignedTeamId,
            lastMessageAt: now,
            unread: true,
          })
          .returning({ id: waConversations.id });
        return { conversationId: conv.id, isNew: true, patientId: createdPatient.id, assigneeId: routed.assigneeId, contactName };
      });
      const conversationId = resolved.conversationId;

      // §13 assignments/new messages: avisa o responsável de uma conversa NOVA
      // auto-atribuída pela distribuição (paridade com WhatsApp/atribuição manual).
      if (resolved.isNew && resolved.assigneeId) {
        await emitNotification({
          userId: resolved.assigneeId,
          companyId: conn.companyId,
          event: "new_conversation",
          title: "Nova conversa atribuída a você",
          body: resolved.contactName,
          href: `/mensagens?c=${conversationId}`,
          entityType: "conversation",
          entityId: conversationId,
          dedupeKey: `new_conversation:${conversationId}:${resolved.assigneeId}`,
        });
      }
      // Fase 7 §1.5: um lead novo vindo do Instagram é uma conversão Lead (CAPI).
      // Fora do lock (efeito externo); só quando a conversa/lead nasceu agora.
      if (resolved.isNew && resolved.patientId) {
        try {
          const { enqueueCapiEvent } = await import("@/lib/marketing/capi");
          await enqueueCapiEvent(conn.companyId, { eventName: "Lead", patientId: resolved.patientId, sourceType: "contact", sourceId: resolved.patientId });
        } catch { /* silencioso */ }
      }

      // Claim atômico de idempotência (mesmo do WhatsApp/INC292): a checagem de mid
      // acima só blinda a reentrega SEQUENCIAL; numa concorrente as duas inseririam
      // a DM. O insert usa onConflictDoNothing contra o índice único parcial do
      // inbound; a reentrega perdedora (sem linha) é no-op. Sem isso, o índice
      // lançaria violação de unicidade na 2a entrega concorrente.
      const inserted = await db
        .insert(waMessages)
        .values({
          companyId: conn.companyId,
          conversationId,
          channelId: null,
          direction: "in",
          kind: info.kind,
          body: info.body,
          mediaUrl: null,
          mediaType: info.mediaType,
          fileName: null,
          providerMessageId: ev.message.mid ?? null,
          status: "delivered",
        })
        .onConflictDoNothing({ target: [waMessages.companyId, waMessages.providerMessageId], where: sql`direction = 'in' AND provider_message_id IS NOT NULL` })
        .returning({ id: waMessages.id });
      if (inserted.length === 0) continue;
      messages++;

      // §13 "new messages": avisa o responsável de uma mensagem nova numa conversa
      // JÁ existente (a nova já pingou em "new_conversation"). Dedupe por mensagem.
      if (!resolved.isNew) {
        await notifyNewInboundMessage({ companyId: conn.companyId, conversationId, messageId: inserted[0].id, contactName: resolved.contactName });
      }
    }
  }

  return { messages };
}
