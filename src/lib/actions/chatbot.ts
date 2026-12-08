"use server";

import { and, eq, asc } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { chatbotFlows, chatbotNodes, chatbotFlowVersions, subscriptions } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { validateFlow, CHATBOT_ACTION_KEYS, CHANNEL_OPTIONS, type FlowNode } from "@/lib/chatbot";
import type { CurrentUser } from "@/lib/auth";
import type { PlanId } from "@/lib/billing";
import type { ChatbotNodeKind, ChatbotOption } from "@/db/schema";

const AI = "ai.view" as const;

async function companyPlan(companyId: string): Promise<PlanId> {
  const rows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  return (rows[0]?.plan as PlanId) ?? "profissional";
}
const actor = (u: CurrentUser) => ({ id: u.id, name: u.name, companyId: u.companyId });
function revalidateFlow(id?: string) {
  revalidatePath("/ia/chatbot");
  if (id) revalidatePath(`/ia/chatbot/${id}`);
}
function touch(user: CurrentUser) {
  return { hasUnpublishedChanges: true, lastEditedBy: user.id, lastEditedByName: user.name, lastEditedAt: new Date(), updatedAt: new Date() };
}
async function loadFlow(user: CurrentUser, id: string) {
  if (!id) return null;
  const rows = await db.select().from(chatbotFlows).where(and(eq(chatbotFlows.id, id), tenantFilter(user, chatbotFlows.companyId, chatbotFlows.clinicId))).limit(1);
  return rows[0] ?? null;
}
async function loadNode(user: CurrentUser, id: string) {
  if (!id) return null;
  const rows = await db.select().from(chatbotNodes).where(and(eq(chatbotNodes.id, id), eq(chatbotNodes.companyId, user.companyId))).limit(1);
  return rows[0] ?? null;
}

// ---- fluxos ----------------------------------------------------------------
export async function createFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const name = String(formData.get("name") ?? "").trim() || "Novo fluxo";
  const template = String(formData.get("template") ?? "");
  const [flow] = await db.insert(chatbotFlows).values({ companyId: user.companyId, clinicId: user.clinicId, name, status: "draft", createdBy: user.id, lastEditedBy: user.id, lastEditedByName: user.name }).returning({ id: chatbotFlows.id });

  if (template === "reception") {
    // Blocos reutilizáveis: menu de abertura + agendamento + info + humano.
    const mk = async (kind: ChatbotNodeKind, title: string, message: string, position: number, action: string | null = null) => {
      const [n] = await db.insert(chatbotNodes).values({ companyId: user.companyId, flowId: flow.id, kind, title, message, action, position }).returning({ id: chatbotNodes.id });
      return n.id;
    };
    const agendaMsg = await mk("message", "Agendamento confirmado", "Perfeito! Um atendente confirma seu horário em instantes.", 4);
    const agenda = await mk("action", "Ver horários", "Deixa eu verificar os horários disponíveis.", 1, "check_availability");
    const info = await mk("message", "Horário e endereço", "Atendemos de segunda a sexta, das 8h às 18h. Rua Exemplo, 123, Centro.", 2);
    const humano = await mk("handoff", "Falar com atendente", "Vou te passar para um atendente da recepção.", 3);
    const start = await mk("message", "Menu inicial", "Olá! Como posso ajudar? Escolha uma opção:", 0);
    await db.update(chatbotNodes).set({ options: [{ label: "Agendar uma consulta", targetNodeId: agenda }, { label: "Horário e endereço", targetNodeId: info }, { label: "Falar com um atendente", targetNodeId: humano }] as ChatbotOption[] }).where(eq(chatbotNodes.id, start));
    await db.update(chatbotNodes).set({ nextNodeId: agendaMsg }).where(eq(chatbotNodes.id, agenda));
    await db.update(chatbotFlows).set({ startNodeId: start }).where(eq(chatbotFlows.id, flow.id));
  }

  await logAudit(actor(user), { action: "chatbot_flow.create", targetType: "chatbot_flow", targetId: flow.id, targetLabel: name, detail: `Criou o fluxo de chatbot "${name}"${template ? " (modelo recepção)" : ""}` });
  redirect(`/ia/chatbot/${flow.id}`);
}

export async function renameFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const f = await loadFlow(user, id);
  if (!f || !name) return;
  await db.update(chatbotFlows).set({ name, ...touch(user) }).where(eq(chatbotFlows.id, id));
  revalidateFlow(id);
}

export async function updateFlowMeta(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const f = await loadFlow(user, id);
  if (!f) return;
  const fallback = String(formData.get("fallback") ?? "") === "ai" ? "ai" : "human";
  const channels = CHANNEL_OPTIONS.filter((c) => formData.getAll("channels").includes(c));
  await db.update(chatbotFlows).set({ fallback, channels, ...touch(user) }).where(eq(chatbotFlows.id, id));
  revalidateFlow(id);
}

export async function setStartNode(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const nodeId = String(formData.get("nodeId") ?? "");
  const f = await loadFlow(user, id);
  const n = await loadNode(user, nodeId);
  if (!f || !n || n.flowId !== id) return;
  await db.update(chatbotFlows).set({ startNodeId: nodeId, ...touch(user) }).where(eq(chatbotFlows.id, id));
  revalidateFlow(id);
}

export async function duplicateFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const src = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!src) return;
  const [flow] = await db.insert(chatbotFlows).values({ companyId: src.companyId, clinicId: src.clinicId, name: `${src.name} (cópia)`, status: "draft", fallback: src.fallback, channels: [], createdBy: user.id, lastEditedBy: user.id, lastEditedByName: user.name }).returning({ id: chatbotFlows.id });
  const nodes = await db.select().from(chatbotNodes).where(eq(chatbotNodes.flowId, src.id)).orderBy(asc(chatbotNodes.position));
  // Recria nós preservando a topologia via mapa de ids antigos→novos.
  const idMap = new Map<string, string>();
  for (const n of nodes) {
    const [c] = await db.insert(chatbotNodes).values({ companyId: src.companyId, flowId: flow.id, kind: n.kind, title: n.title, message: n.message, action: n.action, position: n.position }).returning({ id: chatbotNodes.id });
    idMap.set(n.id, c.id);
  }
  for (const n of nodes) {
    const newId = idMap.get(n.id)!;
    const options = (n.options ?? []).map((o) => ({ label: o.label, targetNodeId: o.targetNodeId ? idMap.get(o.targetNodeId) ?? null : null }));
    await db.update(chatbotNodes).set({ options, nextNodeId: n.nextNodeId ? idMap.get(n.nextNodeId) ?? null : null }).where(eq(chatbotNodes.id, newId));
  }
  if (src.startNodeId) await db.update(chatbotFlows).set({ startNodeId: idMap.get(src.startNodeId) ?? null }).where(eq(chatbotFlows.id, flow.id));
  await logAudit(actor(user), { action: "chatbot_flow.duplicate", targetType: "chatbot_flow", targetId: flow.id, targetLabel: src.name, detail: `Duplicou o fluxo "${src.name}"` });
  redirect(`/ia/chatbot/${flow.id}`);
}

export async function pauseFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  await db.update(chatbotFlows).set({ status: "paused", updatedAt: new Date() }).where(eq(chatbotFlows.id, f.id));
  await logAudit(actor(user), { action: "chatbot_flow.pause", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Pausou o fluxo "${f.name}"` });
  revalidateFlow(f.id);
}

export async function resumeFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  await db.update(chatbotFlows).set({ status: f.publishedVersion > 0 ? "published" : "draft", updatedAt: new Date() }).where(eq(chatbotFlows.id, f.id));
  revalidateFlow(f.id);
}

export async function archiveFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  await db.update(chatbotFlows).set({ status: "paused", archivedAt: new Date(), channels: [], updatedAt: new Date() }).where(eq(chatbotFlows.id, f.id));
  await logAudit(actor(user), { action: "chatbot_flow.archive", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Arquivou o fluxo "${f.name}"` });
  redirect("/ia/chatbot");
}

export async function deleteFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  await db.delete(chatbotFlows).where(eq(chatbotFlows.id, f.id));
  await logAudit(actor(user), { action: "chatbot_flow.delete", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Excluiu o fluxo "${f.name}"` });
  redirect("/ia/chatbot");
}

// ---- nós -------------------------------------------------------------------
async function flowNodes(user: CurrentUser, flowId: string): Promise<FlowNode[]> {
  const rows = await db.select().from(chatbotNodes).where(eq(chatbotNodes.flowId, flowId)).orderBy(asc(chatbotNodes.position));
  return rows.map((n) => ({ id: n.id, kind: n.kind, title: n.title, message: n.message, action: n.action, options: n.options ?? [], nextNodeId: n.nextNodeId }));
}

export async function addNode(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const flowId = String(formData.get("flowId") ?? "");
  const f = await loadFlow(user, flowId);
  if (!f) return;
  const kind = (["message", "action", "handoff"].includes(String(formData.get("kind"))) ? String(formData.get("kind")) : "message") as ChatbotNodeKind;
  const title = String(formData.get("title") ?? "").trim() || "Novo nó";
  const existing = await db.select({ id: chatbotNodes.id }).from(chatbotNodes).where(eq(chatbotNodes.flowId, flowId));
  const [n] = await db.insert(chatbotNodes).values({ companyId: user.companyId, flowId, kind, title, position: existing.length }).returning({ id: chatbotNodes.id });
  // Primeiro nó do fluxo vira automaticamente o início.
  if (existing.length === 0) await db.update(chatbotFlows).set({ startNodeId: n.id }).where(eq(chatbotFlows.id, flowId));
  await db.update(chatbotFlows).set(touch(user)).where(eq(chatbotFlows.id, flowId));
  revalidateFlow(flowId);
}

export async function updateNode(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const n = await loadNode(user, String(formData.get("id") ?? ""));
  if (!n) return;
  const title = String(formData.get("title") ?? n.title).trim() || n.title;
  const message = String(formData.get("message") ?? "").trim();
  const actionRaw = String(formData.get("action") ?? "");
  const action = n.kind === "action" && CHATBOT_ACTION_KEYS.includes(actionRaw) ? actionRaw : n.kind === "action" ? n.action : null;
  const nextRaw = String(formData.get("nextNodeId") ?? "");
  const nextNodeId = nextRaw && nextRaw !== "none" ? nextRaw : null;
  await db.update(chatbotNodes).set({ title, message, action, nextNodeId, updatedAt: new Date() }).where(eq(chatbotNodes.id, n.id));
  await db.update(chatbotFlows).set(touch(user)).where(eq(chatbotFlows.id, n.flowId));
  revalidateFlow(n.flowId);
}

export async function deleteNode(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const n = await loadNode(user, String(formData.get("id") ?? ""));
  if (!n) return;
  await db.delete(chatbotNodes).where(eq(chatbotNodes.id, n.id));
  // Limpa referências pendentes (opções/próximo nó/início).
  const f = await db.select().from(chatbotFlows).where(eq(chatbotFlows.id, n.flowId)).limit(1);
  if (f[0]?.startNodeId === n.id) await db.update(chatbotFlows).set({ startNodeId: null }).where(eq(chatbotFlows.id, n.flowId));
  const siblings = await db.select().from(chatbotNodes).where(eq(chatbotNodes.flowId, n.flowId));
  for (const s of siblings) {
    const opts = (s.options ?? []).filter((o) => o.targetNodeId !== n.id);
    const next = s.nextNodeId === n.id ? null : s.nextNodeId;
    if (opts.length !== (s.options ?? []).length || next !== s.nextNodeId) await db.update(chatbotNodes).set({ options: opts, nextNodeId: next }).where(eq(chatbotNodes.id, s.id));
  }
  await db.update(chatbotFlows).set(touch(user)).where(eq(chatbotFlows.id, n.flowId));
  revalidateFlow(n.flowId);
}

export async function addOption(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const n = await loadNode(user, String(formData.get("nodeId") ?? ""));
  if (!n) return;
  const label = String(formData.get("label") ?? "").trim();
  const targetNodeId = String(formData.get("targetNodeId") ?? "") || null;
  if (!label) return;
  const options = [...(n.options ?? []), { label, targetNodeId }];
  await db.update(chatbotNodes).set({ options, updatedAt: new Date() }).where(eq(chatbotNodes.id, n.id));
  await db.update(chatbotFlows).set(touch(user)).where(eq(chatbotFlows.id, n.flowId));
  revalidateFlow(n.flowId);
}

export async function deleteOption(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const n = await loadNode(user, String(formData.get("nodeId") ?? ""));
  if (!n) return;
  const idx = parseInt(String(formData.get("index") ?? ""), 10);
  if (!Number.isFinite(idx)) return;
  const options = (n.options ?? []).filter((_, i) => i !== idx);
  await db.update(chatbotNodes).set({ options, updatedAt: new Date() }).where(eq(chatbotNodes.id, n.id));
  await db.update(chatbotFlows).set(touch(user)).where(eq(chatbotFlows.id, n.flowId));
  revalidateFlow(n.flowId);
}

// ---- publicar / rollback ---------------------------------------------------
export async function publishFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  const nodes = await flowNodes(user, f.id);
  const plan = await companyPlan(user.companyId);
  if (validateFlow({ startNodeId: f.startNodeId, fallback: f.fallback }, nodes, plan).length > 0) return;
  const version = f.publishedVersion + 1;
  await db.insert(chatbotFlowVersions).values({ companyId: f.companyId, flowId: f.id, version, snapshot: { flow: { name: f.name, fallback: f.fallback, channels: f.channels, startNodeId: f.startNodeId }, nodes }, note: version === 1 ? "Primeira publicação" : "Publicação de alteração", publishedBy: user.id, publishedByName: user.name });
  await db.update(chatbotFlows).set({ status: "published", publishedVersion: version, hasUnpublishedChanges: false, updatedAt: new Date() }).where(eq(chatbotFlows.id, f.id));
  await logAudit(actor(user), { action: "chatbot_flow.publish", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Publicou o fluxo "${f.name}" (versão ${version})` });
  revalidateFlow(f.id);
}

export async function rollbackFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  const version = parseInt(String(formData.get("version") ?? ""), 10);
  if (!f || !Number.isFinite(version)) return;
  const vRows = await db.select().from(chatbotFlowVersions).where(and(eq(chatbotFlowVersions.flowId, f.id), eq(chatbotFlowVersions.version, version))).limit(1);
  const snap = vRows[0]?.snapshot as { flow?: Record<string, unknown>; nodes?: FlowNode[] } | undefined;
  if (!snap?.nodes) return;
  // Recria os nós do snapshot (mapa de ids) e aponta o início.
  await db.delete(chatbotNodes).where(eq(chatbotNodes.flowId, f.id));
  const idMap = new Map<string, string>();
  let pos = 0;
  for (const n of snap.nodes) {
    const [c] = await db.insert(chatbotNodes).values({ companyId: f.companyId, flowId: f.id, kind: n.kind, title: n.title, message: n.message, action: n.action, position: pos++ }).returning({ id: chatbotNodes.id });
    idMap.set(n.id, c.id);
  }
  for (const n of snap.nodes) {
    const newId = idMap.get(n.id)!;
    const options = (n.options ?? []).map((o) => ({ label: o.label, targetNodeId: o.targetNodeId ? idMap.get(o.targetNodeId) ?? null : null }));
    await db.update(chatbotNodes).set({ options, nextNodeId: n.nextNodeId ? idMap.get(n.nextNodeId) ?? null : null }).where(eq(chatbotNodes.id, newId));
  }
  const snapStart = snap.flow?.startNodeId as string | undefined;
  const nextVersion = f.publishedVersion + 1;
  await db.update(chatbotFlows).set({ startNodeId: snapStart ? idMap.get(snapStart) ?? null : null, status: "published", publishedVersion: nextVersion, hasUnpublishedChanges: false, updatedAt: new Date() }).where(eq(chatbotFlows.id, f.id));
  await db.insert(chatbotFlowVersions).values({ companyId: f.companyId, flowId: f.id, version: nextVersion, snapshot: { ...snap, rolledBackFrom: version }, note: `Rollback para a versão ${version}`, publishedBy: user.id, publishedByName: user.name });
  await logAudit(actor(user), { action: "chatbot_flow.rollback", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Reverteu o fluxo "${f.name}" para a versão ${version}` });
  revalidateFlow(f.id);
}
