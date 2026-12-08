"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { aiConversations, knowledgeCollections, knowledgeSources } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { scanSensitive } from "@/lib/knowledge";
import type { CurrentUser } from "@/lib/auth";

const AI = "ai.view" as const;

function audit(user: CurrentUser) {
  return { id: user.id, name: user.name, companyId: user.companyId };
}

async function loadConversation(user: CurrentUser, id: string) {
  if (!id) return null;
  const [row] = await db
    .select()
    .from(aiConversations)
    .where(and(eq(aiConversations.id, id), tenantFilter(user, aiConversations.companyId, aiConversations.clinicId)))
    .limit(1);
  return row ?? null;
}

// Sinaliza uma resposta ruim/arriscada para revisão (spec 11.5). Guarda quem,
// quando e por quê; a ação é auditada.
export async function flagConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("conversationId") ?? "");
  const note = String(formData.get("note") ?? "").trim();
  const conv = await loadConversation(user, id);
  if (!conv) return;

  await db
    .update(aiConversations)
    .set({ flagged: true, flagNote: note || null, flaggedBy: user.id, flaggedByName: user.name, flaggedAt: new Date() })
    .where(eq(aiConversations.id, id));
  await logAudit(audit(user), {
    action: "ai.conversation.flag",
    targetType: "ai_conversation",
    targetId: id,
    targetLabel: conv.contactName,
    detail: `Sinalizou a conversa com ${conv.contactName} para revisão${note ? `: ${note}` : ""}`,
  });
  revalidatePath(`/ia/conversas/${id}`);
  revalidatePath("/ia/conversas");
}

export async function unflagConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("conversationId") ?? "");
  const conv = await loadConversation(user, id);
  if (!conv) return;

  await db
    .update(aiConversations)
    .set({ flagged: false, flagNote: null, flaggedBy: null, flaggedByName: null, flaggedAt: null })
    .where(eq(aiConversations.id, id));
  await logAudit(audit(user), {
    action: "ai.conversation.unflag",
    targetType: "ai_conversation",
    targetId: id,
    targetLabel: conv.contactName,
    detail: `Removeu a sinalização da conversa com ${conv.contactName}`,
  });
  revalidatePath(`/ia/conversas/${id}`);
  revalidatePath("/ia/conversas");
}

// Transforma a pergunta sem resposta da conversa numa entrada de conhecimento
// (FAQ), que entra em "processando" até ser indexada — fecha o laço medir→melhorar
// (spec 11.5 ↔ 11.3). A conversa é marcada como já resolvida em conhecimento para
// não aparecer de novo na lista de to-do. Auditada.
export async function createFaqFromConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("conversationId") ?? "");
  const collectionId = String(formData.get("collectionId") ?? "");
  const answer = String(formData.get("answer") ?? "").trim();
  const conv = await loadConversation(user, id);
  if (!conv || !conv.unansweredQuestion || !answer) return;

  const [col] = await db
    .select({ id: knowledgeCollections.id })
    .from(knowledgeCollections)
    .where(and(eq(knowledgeCollections.id, collectionId), tenantFilter(user, knowledgeCollections.companyId, knowledgeCollections.clinicId)))
    .limit(1);
  if (!col) return;

  const question = conv.unansweredQuestion;
  const content = `${question}\n${answer}`;
  const scan = scanSensitive(content);
  const [created] = await db
    .insert(knowledgeSources)
    .values({
      companyId: user.companyId,
      collectionId,
      type: "faq",
      title: question,
      question,
      answer,
      content,
      status: "processing",
      sensitiveFlagged: scan.flagged,
      createdBy: user.id,
    })
    .returning({ id: knowledgeSources.id });

  await db.update(aiConversations).set({ resolvedToKnowledge: true }).where(eq(aiConversations.id, id));

  await logAudit(audit(user), {
    action: "ai.conversation.to_knowledge",
    targetType: "kb_source",
    targetId: created.id,
    targetLabel: question,
    detail: `Transformou a pergunta sem resposta "${question}" em uma FAQ da base de conhecimento`,
  });
  revalidatePath(`/ia/conversas/${id}`);
  revalidatePath("/ia/conversas");
  revalidatePath(`/ia/conhecimento/${collectionId}`);
}
