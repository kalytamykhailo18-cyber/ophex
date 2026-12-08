"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { waConversations, waMessages, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";

export async function sendMessage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  if (!conversationId || !body) return;

  // Conversa precisa estar no escopo do inquilino. Já trazemos o consentimento
  // do contato vinculado para bloquear envio quando ele tiver sido retirado.
  const rows = await db
    .select({ id: waConversations.id, consent: patients.consentStatus })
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
  // Consentimento LGPD retirado: envio ao paciente bloqueado (spec 5.3 / 6.1).
  if (rows[0].consent === "withdrawn") return;

  await db.insert(waMessages).values({
    companyId: user.companyId,
    conversationId,
    direction: "out",
    body,
  });
  await db
    .update(waConversations)
    .set({ lastMessageAt: new Date(), unread: false })
    .where(eq(waConversations.id, conversationId));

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
