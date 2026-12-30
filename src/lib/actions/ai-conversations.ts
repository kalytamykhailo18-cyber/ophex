"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { aiConversations, knowledgeCollections, knowledgeSources } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { scanSensitive } from "@/lib/knowledge";
import { atKnowledgeSourceCap } from "@/lib/entitlements";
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

  // Só sinaliza na transição real false->true (and + eq(flagged,false) + RETURNING).
  // Sem o gate, o duplo-clique/POST repetido reescrevia flaggedBy/flaggedByName/
  // flaggedAt com um novo carimbo (perdendo quem/quando sinalizou de verdade) e
  // gravava um 2o evento "sinalizou para revisão" na auditoria. O perdedor casa 0
  // linhas e sai sem auditar.
  const flagged = await db
    .update(aiConversations)
    .set({ flagged: true, flagNote: note || null, flaggedBy: user.id, flaggedByName: user.name, flaggedAt: new Date() })
    .where(and(eq(aiConversations.id, id), tenantFilter(user, aiConversations.companyId, aiConversations.clinicId), eq(aiConversations.flagged, false)))
    .returning({ id: aiConversations.id });
  if (!flagged[0]) return;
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

  // Só remove a sinalização na transição real true->false (eq(flagged,true) +
  // RETURNING). Sem o gate, remover a sinalização de uma conversa que já não estava
  // sinalizada gravava um "removeu a sinalização" falso na auditoria. Perdedor sai
  // sem auditar.
  const unflagged = await db
    .update(aiConversations)
    .set({ flagged: false, flagNote: null, flaggedBy: null, flaggedByName: null, flaggedAt: null })
    .where(and(eq(aiConversations.id, id), tenantFilter(user, aiConversations.companyId, aiConversations.clinicId), eq(aiConversations.flagged, true)))
    .returning({ id: aiConversations.id });
  if (!unflagged[0]) return;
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

  // Mesmo teto de fontes do plano que o construtor da base aplica (addFaqSource et
  // al.): criar uma FAQ a partir de uma conversa não pode burlar o limite — sem
  // isto, o atalho "pergunta sem resposta → FAQ" era um caminho sem gate. Checa
  // ANTES do claim atômico para não marcar a conversa como resolvida ao recusar.
  // No teto, NÃO retorna em silêncio (o usuário clicava e nada acontecia, sem saber
  // por quê — fere "todo caso visível" e o auto-atendimento): redireciona com um
  // marcador que a página lê para mostrar um aviso claro do limite do plano, como o
  // caminho de assento em professionals.ts (?err=limite).
  if (await atKnowledgeSourceCap(user.companyId)) redirect(`/ia/conversas/${id}?faq=limite`);

  const question = conv.unansweredQuestion;
  const content = `${question}\n${answer}`;
  const scan = scanSensitive(content);

  // Reivindica a conversa como "resolvida em conhecimento" + insere a FAQ na MESMA
  // transação. O claim atômico (resolvedToKnowledge false->true + RETURNING) impede o
  // duplo-clique de criar DUAS FAQs idênticas (o perdedor casa 0 linhas). Mas o claim
  // e o insert precisam ser atômicos: se ficassem em statements separados e o insert
  // falhasse, a conversa ficaria marcada como resolvida (sumindo da lista de to-do)
  // SEM nenhuma FAQ criada — a pergunta sem resposta se perderia do laço medir->melhorar.
  // Na transação, um insert que falha desfaz o claim e a conversa volta a ser retentável.
  let createdId: string | null = null;
  await db.transaction(async (tx) => {
    const claimed = await tx
      .update(aiConversations)
      .set({ resolvedToKnowledge: true })
      .where(and(eq(aiConversations.id, id), eq(aiConversations.resolvedToKnowledge, false)))
      .returning({ id: aiConversations.id });
    if (!claimed[0]) return; // perdedor do duplo-clique (ou já resolvida): não insere
    const [created] = await tx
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
    createdId = created.id;
  });
  if (!createdId) return; // nada reivindicado/criado

  const created = { id: createdId };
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
