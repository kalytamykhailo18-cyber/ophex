import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { integrations, waConversations, waMessages, patients, clinics } from "@/db/schema";
import { resolveInboundAssignment } from "@/lib/assignment-server";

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

function describe(m: IgMessaging["message"]): { kind: "text" | "image"; body: string; mediaType: string | null } {
  const att = m?.attachments?.[0];
  if (att && att.type && att.type !== "text") {
    const kind = att.type === "image" ? "image" : "image"; // áudio/arquivo do IG caem como anexo genérico
    return { kind, body: `[${att.type}]`, mediaType: null };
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

      // Conversa existente (mesma empresa + plataforma + identificador externo).
      const existing = await db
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

      let conversationId: string;
      if (existing[0]) {
        conversationId = existing[0].id;
        await db
          .update(waConversations)
          .set({ lastMessageAt: now, unread: true, status: "open", snoozedUntil: null })
          .where(eq(waConversations.id, conversationId));
      } else {
        // Contato novo pelo Instagram = lead (sem duplicar). O vínculo a um
        // paciente já existente entre canais é tratado no §1.3.
        const contactName = handle ? `@${handle}` : `Instagram ${from.slice(-6)}`;
        const [createdPatient] = await db
          .insert(patients)
          .values({ companyId: conn.companyId, clinicId, name: contactName, stage: "lead", source: "Instagram" })
          .returning({ id: patients.id });
        const routed = await resolveInboundAssignment(conn.companyId, clinicInfo, {
          businessTeamId: null,
          afterTeamId: null,
        });
        const [conv] = await db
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
        conversationId = conv.id;
        // Fase 7 §1.5: um lead novo vindo do Instagram é uma conversão Lead (CAPI).
        try {
          const { enqueueCapiEvent } = await import("@/lib/marketing/capi");
          await enqueueCapiEvent(conn.companyId, { eventName: "Lead", patientId: createdPatient.id, sourceType: "contact", sourceId: createdPatient.id });
        } catch { /* silencioso */ }
      }

      await db.insert(waMessages).values({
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
      });
      messages++;
    }
  }

  return { messages };
}
