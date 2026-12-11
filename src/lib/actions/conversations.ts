"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { waConversations, waConversationNotes, waConversationTags, tags, teams, whatsappChannels } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

// Garante que a conversa está no escopo do inquilino; devolve o id ou null.
async function ownedConversation(user: Awaited<ReturnType<typeof requireUser>>, conversationId: string) {
  if (!conversationId) return null;
  const rows = await db
    .select({ id: waConversations.id, status: waConversations.status })
    .from(waConversations)
    .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

// Marca a conversa como resolvida ou reabre (§2.7).
export async function setConversationStatus(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const status = formData.get("status") === "resolved" ? "resolved" : "open";
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;
  await db.update(waConversations).set({ status }).where(eq(waConversations.id, conversationId));
  await logAudit(user, { action: "conversation.status", targetType: "wa_conversation", targetId: conversationId, detail: status === "resolved" ? "Marcou a conversa como resolvida." : "Reabriu a conversa." });
  revalidatePath("/mensagens");
}

// §6.3 — um atendente assume a conversa: a IA para de responder (ai_paused).
export async function takeOverConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;
  await db.update(waConversations).set({ aiPaused: true, assigneeId: user.id, unread: false }).where(eq(waConversations.id, conversationId));
  await db.insert(waConversationNotes).values({ companyId: user.companyId, conversationId, authorId: user.id, authorName: user.name, body: "Assumiu o atendimento (IA pausada)." });
  await logAudit(user, { action: "conversation.takeover", targetType: "wa_conversation", targetId: conversationId, detail: "Assumiu o atendimento humano; a IA foi pausada nesta conversa." });
  revalidatePath("/mensagens");
}

// §6.3 — devolve a conversa para a IA retomar o atendimento (despausa).
export async function handBackToAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;
  await db.update(waConversations).set({ aiPaused: false }).where(eq(waConversations.id, conversationId));
  await db.insert(waConversationNotes).values({ companyId: user.companyId, conversationId, authorId: user.id, authorName: user.name, body: "Devolveu o atendimento para a assistente virtual." });
  await logAudit(user, { action: "conversation.handback", targetType: "wa_conversation", targetId: conversationId, detail: "Devolveu a conversa para a IA retomar." });
  revalidatePath("/mensagens");
}

const noteSchema = z.object({ conversationId: z.string().uuid(), body: z.string().trim().min(1).max(2000) });

// Adiciona uma nota interna (§2.6): só a equipe vê; nunca vai ao paciente.
export async function addConversationNote(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const parsed = noteSchema.safeParse({ conversationId: formData.get("conversationId"), body: formData.get("noteBody") });
  if (!parsed.success) return;
  const conv = await ownedConversation(user, parsed.data.conversationId);
  if (!conv) return;
  await db.insert(waConversationNotes).values({
    companyId: user.companyId,
    conversationId: parsed.data.conversationId,
    authorId: user.id,
    authorName: user.name,
    body: parsed.data.body,
  });
  await logAudit(user, { action: "conversation.note", targetType: "wa_conversation", targetId: parsed.data.conversationId, detail: "Registrou uma nota interna na conversa." });
  revalidatePath("/mensagens");
}

const tagSchema = z.object({ conversationId: z.string().uuid(), tagId: z.string().uuid() });

// Aplica uma etiqueta da empresa à conversa (§2.4/§4.1).
export async function tagConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const parsed = tagSchema.safeParse({ conversationId: formData.get("conversationId"), tagId: formData.get("tagId") });
  if (!parsed.success) return;
  const conv = await ownedConversation(user, parsed.data.conversationId);
  if (!conv) return;
  // A etiqueta precisa ser da empresa.
  const tag = await db.select({ id: tags.id, name: tags.name }).from(tags).where(and(eq(tags.id, parsed.data.tagId), eq(tags.companyId, user.companyId))).limit(1);
  if (!tag[0]) return;
  await db
    .insert(waConversationTags)
    .values({ companyId: user.companyId, conversationId: parsed.data.conversationId, tagId: parsed.data.tagId })
    .onConflictDoNothing();
  await logAudit(user, { action: "conversation.tag", targetType: "wa_conversation", targetId: parsed.data.conversationId, targetLabel: tag[0].name, detail: `Etiquetou a conversa com "${tag[0].name}".` });
  revalidatePath("/mensagens");
}

// Atribui a conversa a um setor/equipe (§4.2/§4.4). "" = sem setor.
export async function assignConversationTeam(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const teamIdRaw = String(formData.get("teamId") ?? "").trim();
  const conv = await ownedConversation(user, conversationId);
  if (!conv) return;

  let teamId: string | null = null;
  let teamName = "sem setor";
  if (teamIdRaw) {
    const t = await db.select({ id: teams.id, name: teams.name }).from(teams).where(and(eq(teams.id, teamIdRaw), eq(teams.companyId, user.companyId))).limit(1);
    if (!t[0]) return;
    teamId = t[0].id;
    teamName = t[0].name;
  }
  await db.update(waConversations).set({ assignedTeamId: teamId }).where(eq(waConversations.id, conversationId));
  await logAudit(user, { action: "conversation.team", targetType: "wa_conversation", targetId: conversationId, targetLabel: teamName, detail: `Encaminhou a conversa para o setor: ${teamName}.` });
  revalidatePath("/mensagens");
}

// Move a conversa para outro número oficial conectado (§4.4).
export async function routeConversationToChannel(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const channelId = String(formData.get("channelId") ?? "").trim();
  const conv = await ownedConversation(user, conversationId);
  if (!conv || !channelId) return;
  const ch = await db
    .select({ id: whatsappChannels.id, label: whatsappChannels.label })
    .from(whatsappChannels)
    .where(and(eq(whatsappChannels.id, channelId), eq(whatsappChannels.companyId, user.companyId), eq(whatsappChannels.status, "connected")))
    .limit(1);
  if (!ch[0]) return;
  await db.update(waConversations).set({ channelId: ch[0].id }).where(eq(waConversations.id, conversationId));
  await logAudit(user, { action: "conversation.route", targetType: "wa_conversation", targetId: conversationId, targetLabel: ch[0].label, detail: `Moveu a conversa para o número "${ch[0].label}".` });
  revalidatePath("/mensagens");
}

export async function untagConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const parsed = tagSchema.safeParse({ conversationId: formData.get("conversationId"), tagId: formData.get("tagId") });
  if (!parsed.success) return;
  const conv = await ownedConversation(user, parsed.data.conversationId);
  if (!conv) return;
  await db
    .delete(waConversationTags)
    .where(and(eq(waConversationTags.conversationId, parsed.data.conversationId), eq(waConversationTags.tagId, parsed.data.tagId), eq(waConversationTags.companyId, user.companyId)));
  revalidatePath("/mensagens");
}
