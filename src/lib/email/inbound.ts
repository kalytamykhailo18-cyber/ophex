import "server-only";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { integrations, waConversations, waMessages, patients, clinics } from "@/db/schema";
import { resolveInboundAssignment } from "@/lib/assignment-server";

// Fase 7 §1.2 — E-mail (Gmail) no mesmo inbox. A conta Google da clínica recebe;
// um push/poll entrega o e-mail a /api/webhooks/gmail/<webhookToken>. No DEV o
// mesmo formato é postado para exercitar o fluxo. A conexão vive em integrations
// (key "gmail"); o token identifica a empresa.

export type EmailConnection = typeof integrations.$inferSelect;

export async function resolveEmailConnection(token: string): Promise<EmailConnection | null> {
  if (!token) return null;
  const rows = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.key, "gmail"), eq(integrations.webhookToken, token)))
    .limit(1);
  const row = rows[0];
  if (!row || row.status === "not_connected") return null;
  return row;
}

async function clinicForCompany(companyId: string): Promise<string> {
  const rows = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(eq(clinics.companyId, companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);
  if (!rows[0]) throw new Error("Empresa sem clínica para vincular a conversa.");
  return rows[0].id;
}

const norm = (e: string | null | undefined) => (e ?? "").trim().toLowerCase();

// Casa o e-mail com um contato (paciente) existente da empresa; senão null.
async function matchPatientByEmail(companyId: string, email: string) {
  const want = norm(email);
  if (!want) return null;
  const rows = await db
    .select({ id: patients.id, name: patients.name, email: patients.email })
    .from(patients)
    .where(and(eq(patients.companyId, companyId), isNotNull(patients.email), sql`lower(${patients.email}) = ${want}`))
    .limit(1);
  return rows[0] ?? null;
}

type EmailMessage = { from?: string; fromName?: string; subject?: string; text?: string; messageId?: string };
type EmailPayload = { messages?: EmailMessage[] } & EmailMessage;

// Processa e-mails recebidos: cada um cria/continua uma conversa (platform="email")
// no mesmo inbox, amarrada a um contato. O assunto entra como contexto da mensagem.
export async function handleEmailPayload(conn: EmailConnection, payload: EmailPayload): Promise<{ messages: number }> {
  let messages = 0;
  const clinicId = await clinicForCompany(conn.companyId);
  const clinicRows = await db
    .select({ businessHours: clinics.businessHours, timezone: clinics.timezone })
    .from(clinics)
    .where(eq(clinics.id, clinicId))
    .limit(1);
  const clinicInfo = clinicRows[0]
    ? { businessHours: clinicRows[0].businessHours ?? null, timezone: clinicRows[0].timezone }
    : null;

  const batch = payload.messages ?? (payload.from ? [payload] : []);
  for (const m of batch) {
    const from = norm(m.from);
    if (!from) continue;
    const subject = (m.subject ?? "").trim();
    const text = (m.text ?? "").trim();
    const body = subject ? `Assunto: ${subject}\n\n${text}` : text;
    const now = new Date();

    const existing = await db
      .select()
      .from(waConversations)
      .where(
        and(
          eq(waConversations.companyId, conn.companyId),
          eq(waConversations.platform, "email"),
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
      // Casa com um paciente existente pelo e-mail (§1.3) ou cria um lead.
      const pat = await matchPatientByEmail(conn.companyId, from);
      let patientId = pat?.id ?? null;
      const contactName = pat?.name ?? (m.fromName?.trim() || from);
      if (!patientId) {
        const [created] = await db
          .insert(patients)
          .values({ companyId: conn.companyId, clinicId, name: contactName, email: from, stage: "lead", source: "E-mail" })
          .returning({ id: patients.id });
        patientId = created.id;
        // Fase 7 §1.5: um lead novo vindo de e-mail é uma conversão Lead (CAPI).
        try {
          const { enqueueCapiEvent } = await import("@/lib/marketing/capi");
          await enqueueCapiEvent(conn.companyId, { eventName: "Lead", patientId, sourceType: "contact", sourceId: patientId });
        } catch { /* silencioso */ }
      }
      const routed = await resolveInboundAssignment(conn.companyId, clinicInfo, { businessTeamId: null, afterTeamId: null });
      const [conv] = await db
        .insert(waConversations)
        .values({
          companyId: conn.companyId,
          clinicId,
          platform: "email",
          externalId: from,
          channelId: null,
          patientId,
          contactName,
          phone: null,
          assigneeId: routed.assigneeId,
          assignedTeamId: routed.assignedTeamId,
          lastMessageAt: now,
          unread: true,
        })
        .returning({ id: waConversations.id });
      conversationId = conv.id;
    }

    await db.insert(waMessages).values({
      companyId: conn.companyId,
      conversationId,
      channelId: null,
      direction: "in",
      kind: "text",
      body,
      mediaUrl: null,
      mediaType: null,
      fileName: null,
      providerMessageId: m.messageId ?? null,
      status: "delivered",
    });
    messages++;
  }

  return { messages };
}
