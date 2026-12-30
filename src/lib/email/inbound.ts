import "server-only";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { integrations, waConversations, waMessages, patients, clinics } from "@/db/schema";
import { resolveInboundAssignment } from "@/lib/assignment-server";
import { emitNotification, notifyNewInboundMessage } from "@/lib/notify";
import { withContactLock, type ContactTx } from "@/lib/inbox/contact-lock";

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

// Extrai o endereço cru de um cabeçalho From ("Nome <user@x.com>" → "user@x.com")
// antes de normalizar. Sem isto, um From com nome de exibição (o formato comum do
// Gmail) não casava com patients.email (sempre criava lead novo), amarrava a
// conversa pelo cabeçalho inteiro (threading quebrado por variação de nome) e
// gravava o cabeçalho completo em patients.email. Idempotente num e-mail já cru.
const norm = (e: string | null | undefined) => {
  const raw = (e ?? "").trim();
  const m = raw.match(/<([^>]+)>/);
  return (m ? m[1] : raw).trim().toLowerCase();
};

// Casa o e-mail com um contato (paciente) existente da empresa; senão null.
async function matchPatientByEmail(companyId: string, email: string, exec: ContactTx | typeof db = db) {
  const want = norm(email);
  if (!want) return null;
  const rows = await exec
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
    // Idempotência (entrega/poll at-least-once): um re-poll do mailbox reentrega o
    // mesmo e-mail; o Message-Id (RFC 5322) é único. Se já há uma mensagem de
    // ENTRADA com esse id nesta empresa, a reentrega é um no-op (não duplica o inbox).
    if (m.messageId) {
      const dup = await db
        .select({ id: waMessages.id })
        .from(waMessages)
        .where(and(eq(waMessages.companyId, conn.companyId), eq(waMessages.providerMessageId, m.messageId), eq(waMessages.direction, "in")))
        .limit(1);
      if (dup[0]) continue;
    }
    const subject = (m.subject ?? "").trim();
    const text = (m.text ?? "").trim();
    const body = subject ? `Assunto: ${subject}\n\n${text}` : text;
    const now = new Date();

    // Resolve a conversa + o lead sob o advisory lock por (empresa, e-mail): dois
    // e-mails concorrentes do MESMO remetente novo não criam dois leads nem duas
    // conversas. Só o re-check + os inserts ficam no lock; a mensagem e o CAPI
    // (efeito externo) ficam fora.
    const resolved = await withContactLock(conn.companyId, `email:${from}`, async (tx) => {
      const existing = await tx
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
      if (existing[0]) {
        await tx
          .update(waConversations)
          .set({ lastMessageAt: now, unread: true, status: "open", snoozedUntil: null })
          .where(eq(waConversations.id, existing[0].id));
        return { conversationId: existing[0].id, isNew: false, newLeadId: null as string | null, assigneeId: null as string | null, contactName: existing[0].contactName };
      }
      // Casa com um paciente existente pelo e-mail (§1.3) ou cria um lead.
      const pat = await matchPatientByEmail(conn.companyId, from, tx);
      let patientId = pat?.id ?? null;
      let newLeadId: string | null = null;
      const contactName = pat?.name ?? (m.fromName?.trim() || from);
      if (!patientId) {
        const [created] = await tx
          .insert(patients)
          .values({ companyId: conn.companyId, clinicId, name: contactName, email: from, stage: "lead", source: "E-mail" })
          .returning({ id: patients.id });
        patientId = created.id;
        newLeadId = created.id;
      }
      const routed = await resolveInboundAssignment(conn.companyId, clinicInfo, { businessTeamId: null, afterTeamId: null }, tx);
      const [conv] = await tx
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
      return { conversationId: conv.id, isNew: true, newLeadId, assigneeId: routed.assigneeId, contactName };
    });
    const conversationId = resolved.conversationId;

    // §13 assignments/new messages: avisa o responsável de uma conversa NOVA
    // auto-atribuída pela distribuição (paridade com WhatsApp/Instagram/manual).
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
    // Fase 7 §1.5: um lead novo vindo de e-mail é uma conversão Lead (CAPI).
    // Fora do lock (efeito externo); só quando o lead nasceu agora.
    if (resolved.newLeadId) {
      try {
        const { enqueueCapiEvent } = await import("@/lib/marketing/capi");
        await enqueueCapiEvent(conn.companyId, { eventName: "Lead", patientId: resolved.newLeadId, sourceType: "contact", sourceId: resolved.newLeadId });
      } catch { /* silencioso */ }
    }

    // Claim atômico de idempotência (mesmo do WhatsApp/INC292): a checagem de
    // messageId acima só blinda a reentrega SEQUENCIAL; numa concorrente as duas
    // inseririam o e-mail. onConflictDoNothing contra o índice único parcial do
    // inbound; a reentrega perdedora (sem linha) é no-op. Sem isso, o índice
    // lançaria violação de unicidade na 2a entrega concorrente.
    const inserted = await db
      .insert(waMessages)
      .values({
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

  return { messages };
}
