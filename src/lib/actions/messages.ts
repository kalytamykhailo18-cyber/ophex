"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { waConversations, waMessages } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";

export async function sendMessage(formData: FormData): Promise<void> {
  const user = await requireUser();
  const conversationId = String(formData.get("conversationId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  if (!conversationId || !body) return;

  // Conversa precisa estar no escopo do inquilino.
  const rows = await db
    .select({ id: waConversations.id })
    .from(waConversations)
    .where(
      and(
        eq(waConversations.id, conversationId),
        tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      ),
    )
    .limit(1);
  if (!rows[0]) return;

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
