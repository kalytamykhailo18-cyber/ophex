"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, waMessages, assignmentSettings, clinics } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { getAssignmentSettings, eligibleAssignees } from "@/lib/assignment-server";
import { pickAssignee, isAssignmentMode } from "@/lib/assignment";
import { okResult, type FormResult } from "@/lib/form-result";

// Assume/atribui/tira o responsável de uma conversa (spec §17). "" = sem
// responsável. Só quem tem inbox.view; o alvo precisa ser elegível na empresa.
export async function assignConversation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const conversationId = String(formData.get("conversationId") ?? "");
  const assigneeIdRaw = String(formData.get("assigneeId") ?? "").trim();
  if (!conversationId) redirect("/mensagens");

  const conv = (
    await db
      .select({ id: waConversations.id, contactName: waConversations.contactName, assigneeId: waConversations.assigneeId })
      .from(waConversations)
      .where(and(eq(waConversations.id, conversationId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
      .limit(1)
  )[0];
  if (!conv) redirect("/mensagens");

  const eligible = await eligibleAssignees(user.companyId);

  let assigneeId: string | null = null;
  let assigneeName = "Sem responsável";
  if (assigneeIdRaw) {
    const match = eligible.find((e) => e.id === assigneeIdRaw);
    if (!match) redirect(`/mensagens?c=${conversationId}&err=responsavel`);
    assigneeId = match.id;
    assigneeName = match.name;
  }

  // Conflito de concorrência (§4c): outro agente mudou o responsável desde que
  // esta tela carregou. Em vez de sobrescrever em silêncio, mostra quem está no
  // comando e pede confirmação — a menos que o envio já venha confirmado (force).
  const sentKnown = formData.has("knownAssigneeId");
  const knownAssigneeId = String(formData.get("knownAssigneeId") ?? "").trim();
  const force = String(formData.get("force") ?? "") === "1";
  const current = conv.assigneeId ?? "";
  if (sentKnown && !force && current !== knownAssigneeId) {
    const currentName = current ? eligible.find((e) => e.id === current)?.name ?? "outro responsável" : "ninguém (sem responsável)";
    redirect(`/mensagens?c=${conversationId}&conflict=${encodeURIComponent(currentName)}&want=${encodeURIComponent(assigneeIdRaw)}`);
  }

  await db.update(waConversations).set({ assigneeId }).where(eq(waConversations.id, conversationId));
  await logAudit(user, { action: "conversation.assign", targetType: "conversation", targetId: conversationId, targetLabel: conv.contactName, detail: `Definiu o responsável de ${conv.contactName}: ${assigneeName}.` });
  revalidatePath("/mensagens");
  redirect(`/mensagens?c=${conversationId}&saved=responsavel`);
}

// Novo contato/lead entrando (spec §17). Em produção é o webhook do WhatsApp; no
// painel, a secretária registra um lead que chegou por telefone/balcão. Aplica a
// regra de distribuição para já cair com (ou sem) responsável.
export async function createLead(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "inbox.view");
  const name = String(formData.get("name") ?? "").trim();
  const phone = String(formData.get("phone") ?? "").trim();
  if (!name || !phone) redirect("/mensagens/novo?err=dados");

  // Clínica do lead: a do usuário, se preso a uma; senão a primeira da empresa.
  let clinicId = user.clinicId;
  if (!clinicId) {
    const c = (await db.select({ id: clinics.id }).from(clinics).where(eq(clinics.companyId, user.companyId)).orderBy(asc(clinics.id)).limit(1))[0];
    if (!c) redirect("/mensagens/novo?err=clinica");
    clinicId = c.id;
  }

  const settings = await getAssignmentSettings(user.companyId);
  const eligible = await eligibleAssignees(user.companyId);
  const { assigneeId, nextCursor } = pickAssignee(settings.mode, eligible.map((e) => e.id), settings.rrCursor, settings.fixedUserId);

  const conv = (
    await db
      .insert(waConversations)
      .values({ companyId: user.companyId, clinicId, contactName: name, phone, assigneeId, unread: true })
      .returning({ id: waConversations.id })
  )[0];
  await db.insert(waMessages).values({ companyId: user.companyId, conversationId: conv.id, direction: "in", body: "Olá, gostaria de informações." });

  // Avança o cursor do rodízio para o próximo lead.
  if (settings.mode === "round_robin") {
    await db
      .insert(assignmentSettings)
      .values({ companyId: user.companyId, mode: settings.mode, fixedUserId: settings.fixedUserId, rrCursor: nextCursor })
      .onConflictDoUpdate({ target: assignmentSettings.companyId, set: { rrCursor: nextCursor, updatedAt: new Date() } });
  }

  const who = assigneeId ? eligible.find((e) => e.id === assigneeId)?.name ?? "um responsável" : "sem responsável";
  await logAudit(user, { action: "lead.create", targetType: "conversation", targetId: conv.id, targetLabel: name, detail: `Novo lead ${name} registrado (${who}).` });
  revalidatePath("/mensagens");
  redirect(`/mensagens?c=${conv.id}&saved=lead`);
}

// Salva a regra de distribuição (spec §17). Administração (settings.view).
export async function saveAssignmentSettings(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const modeRaw = String(formData.get("mode") ?? "");
  const mode = isAssignmentMode(modeRaw) ? modeRaw : "manual";
  let fixedUserId: string | null = String(formData.get("fixedUserId") ?? "").trim() || null;

  if (mode === "fixed" && fixedUserId) {
    const eligible = await eligibleAssignees(user.companyId);
    if (!eligible.some((e) => e.id === fixedUserId)) fixedUserId = null;
  }
  if (mode !== "fixed") fixedUserId = null;

  await db
    .insert(assignmentSettings)
    .values({ companyId: user.companyId, mode, fixedUserId })
    .onConflictDoUpdate({ target: assignmentSettings.companyId, set: { mode, fixedUserId, updatedAt: new Date() } });

  await logAudit(user, { action: "assignment.settings", targetType: "assignment", detail: `Regra de distribuição de leads: ${mode}.` });
  revalidatePath("/configuracoes/distribuicao");
  return okResult("Regra de distribuição salva.");
}
