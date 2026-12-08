"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { knowledgeCollections, knowledgeSources, knowledgeCollectionAgents, aiAgents, subscriptions } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { scanSensitive } from "@/lib/knowledge";
import { PLANS } from "@/lib/billing";
import type { CurrentUser } from "@/lib/auth";
import type { PlanId } from "@/lib/billing";

const AI = "ai.view" as const;

// Tipos/tamanho aceitos no "upload" (a extração real é da Fase 4).
const ALLOWED_EXT = ["pdf", "doc", "docx", "txt", "md"];
const MAX_BYTES = 10 * 1024 * 1024;

async function companyPlan(companyId: string): Promise<PlanId> {
  const rows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  return (rows[0]?.plan as PlanId) ?? "profissional";
}

// Quantas fontes a empresa já tem vs. o limite do plano (limits.files).
async function sourceCount(companyId: string): Promise<number> {
  const rows = await db.select({ n: sql<number>`count(*)` }).from(knowledgeSources).where(eq(knowledgeSources.companyId, companyId));
  return Number(rows[0]?.n ?? 0);
}
async function atSourceCap(user: CurrentUser): Promise<boolean> {
  const plan = await companyPlan(user.companyId);
  return (await sourceCount(user.companyId)) >= PLANS[plan].limits.files;
}

function revalidateKb(collectionId?: string) {
  revalidatePath("/ia/conhecimento");
  if (collectionId) revalidatePath(`/ia/conhecimento/${collectionId}`);
}
const actor = (u: CurrentUser) => ({ id: u.id, name: u.name, companyId: u.companyId });

async function loadCollection(user: CurrentUser, id: string) {
  if (!id) return null;
  const rows = await db.select().from(knowledgeCollections).where(and(eq(knowledgeCollections.id, id), tenantFilter(user, knowledgeCollections.companyId, knowledgeCollections.clinicId))).limit(1);
  return rows[0] ?? null;
}
async function loadSource(user: CurrentUser, id: string) {
  if (!id) return null;
  const rows = await db.select().from(knowledgeSources).where(and(eq(knowledgeSources.id, id), eq(knowledgeSources.companyId, user.companyId))).limit(1);
  return rows[0] ?? null;
}

// ---- coleções --------------------------------------------------------------
export async function createCollection(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return;
  const description = String(formData.get("description") ?? "").trim();
  const scope = String(formData.get("scope") ?? "") === "tenant" ? "tenant" : "agents";
  const [created] = await db.insert(knowledgeCollections).values({ companyId: user.companyId, clinicId: user.clinicId, name, description, scope, createdBy: user.id }).returning({ id: knowledgeCollections.id });
  await logAudit(actor(user), { action: "kb_collection.create", targetType: "kb_collection", targetId: created.id, targetLabel: name, detail: `Criou a coleção de conhecimento "${name}"` });
  redirect(`/ia/conhecimento/${created.id}`);
}

export async function updateCollection(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const c = await loadCollection(user, id);
  if (!c) return;
  const name = String(formData.get("name") ?? c.name).trim() || c.name;
  const description = String(formData.get("description") ?? "").trim();
  const scope = String(formData.get("scope") ?? c.scope) === "tenant" ? "tenant" : "agents";
  await db.update(knowledgeCollections).set({ name, description, scope, updatedAt: new Date() }).where(eq(knowledgeCollections.id, id));
  revalidateKb(id);
}

export async function deleteCollection(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const c = await loadCollection(user, id);
  if (!c) return;
  await db.delete(knowledgeCollections).where(eq(knowledgeCollections.id, id));
  await logAudit(actor(user), { action: "kb_collection.delete", targetType: "kb_collection", targetId: id, targetLabel: c.name, detail: `Excluiu a coleção "${c.name}"` });
  redirect("/ia/conhecimento");
}

// ---- fontes ----------------------------------------------------------------
async function insertSource(user: CurrentUser, collectionId: string, values: Partial<typeof knowledgeSources.$inferInsert> & { title: string; type: "file" | "text" | "faq" | "link"; content: string }) {
  const scan = scanSensitive(values.content);
  const [created] = await db
    .insert(knowledgeSources)
    .values({
      companyId: user.companyId,
      collectionId,
      status: "processing",
      sensitiveFlagged: scan.flagged,
      createdBy: user.id,
      ...values,
    })
    .returning({ id: knowledgeSources.id });
  await logAudit(actor(user), { action: "kb_source.add", targetType: "kb_source", targetId: created.id, targetLabel: values.title, detail: `Adicionou a fonte "${values.title}" (${values.type})${scan.flagged ? " · possível dado sensível" : ""}` });
  return created.id;
}

export async function addTextSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const c = await loadCollection(user, collectionId);
  const title = String(formData.get("title") ?? "").trim();
  const content = String(formData.get("content") ?? "").trim();
  if (!c || !title || !content) return;
  if (await atSourceCap(user)) return; // limite do plano
  await insertSource(user, collectionId, { type: "text", title, content });
  revalidateKb(collectionId);
}

export async function addFaqSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const c = await loadCollection(user, collectionId);
  const question = String(formData.get("question") ?? "").trim();
  const answer = String(formData.get("answer") ?? "").trim();
  if (!c || !question || !answer) return;
  if (await atSourceCap(user)) return;
  await insertSource(user, collectionId, { type: "faq", title: question, question, answer, content: `${question}\n${answer}` });
  revalidateKb(collectionId);
}

export async function addLinkSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const c = await loadCollection(user, collectionId);
  const url = String(formData.get("url") ?? "").trim();
  const title = String(formData.get("title") ?? "").trim() || url;
  const content = String(formData.get("content") ?? "").trim();
  if (!c || !/^https?:\/\//.test(url)) return;
  if (await atSourceCap(user)) return;
  await insertSource(user, collectionId, { type: "link", title, sourceUrl: url, content });
  revalidateKb(collectionId);
}

// "Upload" simulado: validamos extensão e tamanho; conteúdo = texto extraído
// (na Fase 4 a extração é real a partir do binário).
export async function addFileSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const c = await loadCollection(user, collectionId);
  const fileName = String(formData.get("fileName") ?? "").trim();
  const content = String(formData.get("content") ?? "").trim();
  const sizeBytes = Math.max(0, Math.round(parseFloat(String(formData.get("sizeKb") ?? "0")) * 1024)) || content.length;
  if (!c || !fileName) return;
  if (await atSourceCap(user)) return;
  const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
  const title = fileName;
  // Tipo/tamanho inválidos → a fonte entra como "falhou", com o motivo (spec 11.3).
  if (!ALLOWED_EXT.includes(ext)) {
    const scan = scanSensitive(content);
    await db.insert(knowledgeSources).values({ companyId: user.companyId, collectionId, type: "file", title, fileName, content, sizeBytes, status: "failed", failReason: "Tipo de arquivo não suportado.", sensitiveFlagged: scan.flagged, createdBy: user.id });
    revalidateKb(collectionId);
    return;
  }
  if (sizeBytes > MAX_BYTES) {
    await db.insert(knowledgeSources).values({ companyId: user.companyId, collectionId, type: "file", title, fileName, content, sizeBytes, status: "failed", failReason: "Arquivo grande demais (máx. 10 MB).", createdBy: user.id });
    revalidateKb(collectionId);
    return;
  }
  await insertSource(user, collectionId, { type: "file", title, fileName, sizeBytes, content });
  revalidateKb(collectionId);
}

// Concluir a indexação (processing/outdated → ready). Bloqueado se houver dado
// sensível ainda não confirmado pelo gestor (LGPD).
export async function indexSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s || s.status === "ready") return;
  if (s.sensitiveFlagged && !s.sensitiveConfirmed) return; // precisa confirmar antes
  await db.update(knowledgeSources).set({ status: "ready", lastIndexedAt: new Date(), updatedAt: new Date() }).where(eq(knowledgeSources.id, s.id));
  await logAudit(actor(user), { action: "kb_source.index", targetType: "kb_source", targetId: s.id, targetLabel: s.title, detail: `Indexou a fonte "${s.title}"` });
  revalidateKb(s.collectionId);
}

export async function confirmSensitive(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  await db.update(knowledgeSources).set({ sensitiveConfirmed: true, updatedAt: new Date() }).where(eq(knowledgeSources.id, s.id));
  await logAudit(actor(user), { action: "kb_source.sensitive_ok", targetType: "kb_source", targetId: s.id, targetLabel: s.title, detail: `Confirmou o tratamento de dado sensível em "${s.title}" (LGPD)` });
  revalidateKb(s.collectionId);
}

export async function editSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  const title = String(formData.get("title") ?? s.title).trim() || s.title;
  const content = String(formData.get("content") ?? "").trim();
  const scan = scanSensitive(content);
  // Editar invalida o índice: vira "desatualizada" até reindexar.
  await db.update(knowledgeSources).set({ title, content, status: "outdated", sensitiveFlagged: scan.flagged, sensitiveConfirmed: scan.flagged ? s.sensitiveConfirmed : false, updatedAt: new Date() }).where(eq(knowledgeSources.id, s.id));
  revalidateKb(s.collectionId);
}

export async function replaceSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  const content = String(formData.get("content") ?? "").trim();
  if (!content) return;
  await db.update(knowledgeSources).set({ content, version: s.version + 1, status: "processing", updatedAt: new Date() }).where(eq(knowledgeSources.id, s.id));
  await logAudit(actor(user), { action: "kb_source.replace", targetType: "kb_source", targetId: s.id, targetLabel: s.title, detail: `Substituiu o conteúdo de "${s.title}" (v${s.version + 1})` });
  revalidateKb(s.collectionId);
}

export async function toggleSourceEnabled(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  await db.update(knowledgeSources).set({ enabled: !s.enabled, updatedAt: new Date() }).where(eq(knowledgeSources.id, s.id));
  revalidateKb(s.collectionId);
}

export async function deleteSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  await db.delete(knowledgeSources).where(eq(knowledgeSources.id, s.id));
  await logAudit(actor(user), { action: "kb_source.delete", targetType: "kb_source", targetId: s.id, targetLabel: s.title, detail: `Removeu a fonte "${s.title}"` });
  revalidateKb(s.collectionId);
}

// ---- atribuição a agentes --------------------------------------------------
export async function assignCollectionAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const agentId = String(formData.get("agentId") ?? "");
  const c = await loadCollection(user, collectionId);
  if (!c || !agentId) return;
  // Agente precisa ser da empresa.
  const ag = await db.select({ id: aiAgents.id, name: aiAgents.name }).from(aiAgents).where(and(eq(aiAgents.id, agentId), tenantFilter(user, aiAgents.companyId, aiAgents.clinicId))).limit(1);
  if (!ag[0]) return;
  await db.insert(knowledgeCollectionAgents).values({ collectionId, agentId }).onConflictDoNothing();
  await logAudit(actor(user), { action: "kb_collection.assign", targetType: "kb_collection", targetId: collectionId, targetLabel: c.name, detail: `Atribuiu a coleção "${c.name}" ao agente "${ag[0].name}"` });
  revalidateKb(collectionId);
}

export async function unassignCollectionAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const agentId = String(formData.get("agentId") ?? "");
  const c = await loadCollection(user, collectionId);
  if (!c) return;
  await db.delete(knowledgeCollectionAgents).where(and(eq(knowledgeCollectionAgents.collectionId, collectionId), eq(knowledgeCollectionAgents.agentId, agentId)));
  revalidateKb(collectionId);
}
