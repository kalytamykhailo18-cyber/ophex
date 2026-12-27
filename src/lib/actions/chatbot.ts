"use server";

import { and, eq, ne, asc, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { chatbotFlows, chatbotNodes, chatbotFlowVersions, subscriptions, aiChannelAssignments } from "@/db/schema";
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

  // Fluxo + nós do modelo + ligações numa ÚNICA transação (tudo-ou-nada, igual a
  // createPipeline/duplicateFlow). O modelo "recepção" monta vários nós e as opções
  // que apontam entre eles; fora de uma transação, uma falha no meio deixaria um
  // fluxo pela metade (nó inicial sem opções, opções apontando para nós que não
  // existem, ou o flow sem startNodeId) que abre quebrado no editor. O redirect fica
  // FORA da transação: ele lança o sinal de controle do Next e, dentro do callback,
  // seria lido como erro e reverteria o fluxo recém-criado.
  const flowId = await db.transaction(async (tx) => {
    const [flow] = await tx.insert(chatbotFlows).values({ companyId: user.companyId, clinicId: user.clinicId, name, status: "draft", createdBy: user.id, lastEditedBy: user.id, lastEditedByName: user.name }).returning({ id: chatbotFlows.id });

    if (template === "reception") {
      // Blocos reutilizáveis: menu de abertura + agendamento + info + humano.
      const mk = async (kind: ChatbotNodeKind, title: string, message: string, position: number, action: string | null = null) => {
        const [n] = await tx.insert(chatbotNodes).values({ companyId: user.companyId, flowId: flow.id, kind, title, message, action, position }).returning({ id: chatbotNodes.id });
        return n.id;
      };
      const agendaMsg = await mk("message", "Agendamento confirmado", "Perfeito! Um atendente confirma seu horário em instantes.", 4);
      const agenda = await mk("action", "Ver horários", "Deixa eu verificar os horários disponíveis.", 1, "check_availability");
      const info = await mk("message", "Horário e endereço", "Atendemos de segunda a sexta, das 8h às 18h. Rua Exemplo, 123, Centro.", 2);
      const humano = await mk("handoff", "Falar com atendente", "Vou te passar para um atendente da recepção.", 3);
      const start = await mk("message", "Menu inicial", "Olá! Como posso ajudar? Escolha uma opção:", 0);
      await tx.update(chatbotNodes).set({ options: [{ label: "Agendar uma consulta", targetNodeId: agenda }, { label: "Horário e endereço", targetNodeId: info }, { label: "Falar com um atendente", targetNodeId: humano }] as ChatbotOption[] }).where(eq(chatbotNodes.id, start));
      await tx.update(chatbotNodes).set({ nextNodeId: agendaMsg }).where(eq(chatbotNodes.id, agenda));
      await tx.update(chatbotFlows).set({ startNodeId: start }).where(eq(chatbotFlows.id, flow.id));
    }
    return flow.id;
  });

  await logAudit(actor(user), { action: "chatbot_flow.create", targetType: "chatbot_flow", targetId: flowId, targetLabel: name, detail: `Criou o fluxo de chatbot "${name}"${template ? " (modelo recepção)" : ""}` });
  redirect(`/ia/chatbot/${flowId}`);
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
  // Cópia inteira (fluxo + todos os nós + religação da topologia) numa ÚNICA
  // transação (tudo-ou-nada): fora dela, uma falha no meio do laço deixaria uma
  // cópia com nós faltando ou opções/startNode apontando para o nada. O redirect
  // fica FORA da transação (lança o controle do Next; dentro reverteria a cópia).
  const flowId = await db.transaction(async (tx) => {
    const [flow] = await tx.insert(chatbotFlows).values({ companyId: src.companyId, clinicId: src.clinicId, name: `${src.name} (cópia)`, status: "draft", fallback: src.fallback, channels: [], createdBy: user.id, lastEditedBy: user.id, lastEditedByName: user.name }).returning({ id: chatbotFlows.id });
    const nodes = await tx.select().from(chatbotNodes).where(eq(chatbotNodes.flowId, src.id)).orderBy(asc(chatbotNodes.position));
    // Recria nós preservando a topologia via mapa de ids antigos→novos.
    const idMap = new Map<string, string>();
    for (const n of nodes) {
      const [c] = await tx.insert(chatbotNodes).values({ companyId: src.companyId, flowId: flow.id, kind: n.kind, title: n.title, message: n.message, action: n.action, position: n.position }).returning({ id: chatbotNodes.id });
      idMap.set(n.id, c.id);
    }
    for (const n of nodes) {
      const newId = idMap.get(n.id)!;
      const options = (n.options ?? []).map((o) => ({ label: o.label, targetNodeId: o.targetNodeId ? idMap.get(o.targetNodeId) ?? null : null }));
      await tx.update(chatbotNodes).set({ options, nextNodeId: n.nextNodeId ? idMap.get(n.nextNodeId) ?? null : null }).where(eq(chatbotNodes.id, newId));
    }
    if (src.startNodeId) await tx.update(chatbotFlows).set({ startNodeId: idMap.get(src.startNodeId) ?? null }).where(eq(chatbotFlows.id, flow.id));
    return flow.id;
  });
  await logAudit(actor(user), { action: "chatbot_flow.duplicate", targetType: "chatbot_flow", targetId: flowId, targetLabel: src.name, detail: `Duplicou o fluxo "${src.name}"` });
  redirect(`/ia/chatbot/${flowId}`);
}

export async function pauseFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  // Transicao condicionada a uma MUDANCA real de status (ne "paused" + RETURNING): o
  // status lido e anterior a escrita. Sem o gate, um duplo clique em "Pausar" - ou
  // pausar um fluxo ja arquivado (archiveFlow ja deixa status="paused") - gravava uma
  // trilha "Pausou o fluxo" falsa sem nada mudar. So o vencedor da transicao audita.
  const paused = await db
    .update(chatbotFlows)
    .set({ status: "paused", updatedAt: new Date() })
    .where(and(eq(chatbotFlows.id, f.id), ne(chatbotFlows.status, "paused")))
    .returning({ id: chatbotFlows.id });
  if (!paused[0]) { revalidateFlow(f.id); return; }
  await logAudit(actor(user), { action: "chatbot_flow.pause", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Pausou o fluxo "${f.name}"` });
  revalidateFlow(f.id);
}

export async function resumeFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  if (f.archivedAt) return; // arquivar é terminal: retomar não ressuscita um fluxo arquivado
  // Retomar = tirar da pausa: vai para "publicado" se já houve publicação (volta ao
  // ar), senão volta a "rascunho". Condicionado a estar REALMENTE pausado (eq status
  // "paused" + isNull(archivedAt) + RETURNING), espelhando o gate de pauseFlow: sem ele,
  // um duplo clique — ou retomar um fluxo que já não estava pausado — fazia uma escrita
  // à toa e gravaria uma trilha "Retomou o fluxo" falsa sem nada mudar. O perdedor casa
  // 0 linhas e sai sem auditar. O isNull(archivedAt) na escrita fecha a janela entre o
  // load e o update (um arquivamento concorrente não pode ser "retomado").
  const status: "published" | "draft" = f.publishedVersion > 0 ? "published" : "draft";
  const resumed = await db
    .update(chatbotFlows)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(chatbotFlows.id, f.id), eq(chatbotFlows.status, "paused"), isNull(chatbotFlows.archivedAt)))
    .returning({ id: chatbotFlows.id });
  if (!resumed[0]) { revalidateFlow(f.id); return; }
  // Retomar um fluxo é tão auditável quanto pausá-lo (simetria com pauseFlow): a
  // trilha precisa registrar quando um fluxo voltou a atender. A mensagem diz se ele
  // voltou AO AR ou apenas a rascunho, para a trilha não sugerir que um rascunho atende.
  await logAudit(actor(user), {
    action: "chatbot_flow.resume",
    targetType: "chatbot_flow",
    targetId: f.id,
    targetLabel: f.name,
    detail:
      status === "published"
        ? `Retomou o fluxo "${f.name}" (voltou ao ar)`
        : `Retomou o fluxo "${f.name}" (continua como rascunho, ainda não atende)`,
  });
  revalidateFlow(f.id);
}

export async function archiveFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  // Arquivar tira o fluxo de atividade; se ele estava atribuído a um canal em modo
  // "menu_chatbot", deixar a atribuição apontando para um fluxo arquivado (que não
  // roda) é um estado incoerente que silenciosamente para de atender — a mesma
  // classe que deleteFlow e archiveAgent já tratam. Devolve qualquer janela
  // (comercial / fora do horário) que usava este fluxo ao modo "unassigned" (cai
  // para a fila humana, a lacuna fica à vista em /ia/canais), na MESMA transação
  // do arquivamento para não deixar um estado parcial.
  //
  // Arquivamento condicionado a AINDA não estar arquivado (isNull(archivedAt) +
  // RETURNING), espelhando o archiveAgent (INC685): o archivedAt lido no loadFlow é
  // anterior à escrita. Sem o gate, um 2o "Arquivar" (duplo clique) sobrescrevia o
  // archivedAt com um carimbo mais recente E gravava uma 2a trilha "Arquivou o fluxo"
  // para uma única ação. Só o 1o arquivamento reseta os canais e audita; o 2o vê 0
  // linhas e desiste (os resets de canal já seriam no-ops, nenhum canal ainda aponta
  // para o fluxo arquivado).
  const archived = await db.transaction(async (tx) => {
    const done = await tx
      .update(chatbotFlows)
      .set({ status: "paused", archivedAt: new Date(), channels: [], updatedAt: new Date() })
      .where(and(eq(chatbotFlows.id, f.id), isNull(chatbotFlows.archivedAt)))
      .returning({ id: chatbotFlows.id });
    if (done.length === 0) return false;
    await tx
      .update(aiChannelAssignments)
      .set({ businessMode: "unassigned", businessFlowId: null, updatedBy: user.id, updatedAt: new Date() })
      .where(and(eq(aiChannelAssignments.companyId, f.companyId), eq(aiChannelAssignments.businessFlowId, f.id)));
    await tx
      .update(aiChannelAssignments)
      .set({ afterMode: "unassigned", afterFlowId: null, updatedBy: user.id, updatedAt: new Date() })
      .where(and(eq(aiChannelAssignments.companyId, f.companyId), eq(aiChannelAssignments.afterFlowId, f.id)));
    return true;
  });
  if (archived) {
    await logAudit(actor(user), { action: "chatbot_flow.archive", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Arquivou o fluxo "${f.name}"` });
  }
  redirect("/ia/chatbot");
}

export async function deleteFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  if (!f) return;
  // Se o fluxo estava atribuído a um canal, a FK (set null) zera só o flowId e
  // deixaria o canal em modo "menu_chatbot" SEM fluxo — um estado incoerente que
  // silenciosamente para de atender. Antes de excluir, devolve qualquer slot
  // (horário comercial / fora do horário) que apontava para este fluxo ao modo
  // "unassigned", para a configuração do canal ficar coerente.
  await db.transaction(async (tx) => {
    await tx
      .update(aiChannelAssignments)
      .set({ businessMode: "unassigned", businessFlowId: null, updatedBy: user.id, updatedAt: new Date() })
      .where(and(eq(aiChannelAssignments.companyId, f.companyId), eq(aiChannelAssignments.businessFlowId, f.id)));
    await tx
      .update(aiChannelAssignments)
      .set({ afterMode: "unassigned", afterFlowId: null, updatedBy: user.id, updatedAt: new Date() })
      .where(and(eq(aiChannelAssignments.companyId, f.companyId), eq(aiChannelAssignments.afterFlowId, f.id)));
    await tx.delete(chatbotFlows).where(eq(chatbotFlows.id, f.id));
  });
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
  if (f.archivedAt) return; // arquivar é terminal: não republica um fluxo arquivado (ressuscitaria como atribuível ao canal)
  const nodes = await flowNodes(user, f.id);
  const plan = await companyPlan(user.companyId);
  if (validateFlow({ startNodeId: f.startNodeId, fallback: f.fallback }, nodes, plan).length > 0) return;
  // Serializa publicações concorrentes do MESMO fluxo (advisory lock por fluxo):
  // version = publishedVersion+1 era read-then-insert sem trava e o índice
  // (flow_id, version) NÃO é único — dois cliques em "Publicar" gravavam DUAS
  // entradas com o mesmo número; e snapshot + ponteiro ficavam fora de transação
  // (falha no meio = versão órfã). Mesmo padrão do publishAgent (INC453).
  const version = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chatbot-flow-version:${f.id}`}, 0))`);
    const [cur] = await tx.select({ publishedVersion: chatbotFlows.publishedVersion }).from(chatbotFlows).where(eq(chatbotFlows.id, f.id)).limit(1);
    const v = (cur?.publishedVersion ?? f.publishedVersion) + 1;
    await tx.insert(chatbotFlowVersions).values({ companyId: f.companyId, flowId: f.id, version: v, snapshot: { flow: { name: f.name, fallback: f.fallback, channels: f.channels, startNodeId: f.startNodeId }, nodes }, note: v === 1 ? "Primeira publicação" : "Publicação de alteração", publishedBy: user.id, publishedByName: user.name });
    await tx.update(chatbotFlows).set({ status: "published", publishedVersion: v, hasUnpublishedChanges: false, updatedAt: new Date() }).where(eq(chatbotFlows.id, f.id));
    return v;
  });
  await logAudit(actor(user), { action: "chatbot_flow.publish", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Publicou o fluxo "${f.name}" (versão ${version})` });
  revalidateFlow(f.id);
}

export async function rollbackFlow(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const f = await loadFlow(user, String(formData.get("id") ?? ""));
  const version = parseInt(String(formData.get("version") ?? ""), 10);
  if (!f || !Number.isFinite(version)) return;
  if (f.archivedAt) return; // arquivar é terminal: rollback re-publica, não ressuscita um fluxo arquivado
  const vRows = await db.select().from(chatbotFlowVersions).where(and(eq(chatbotFlowVersions.flowId, f.id), eq(chatbotFlowVersions.version, version))).limit(1);
  const snap = vRows[0]?.snapshot as { flow?: Record<string, unknown>; nodes?: FlowNode[] } | undefined;
  if (!snap?.nodes) return;
  // Reverter RE-PUBLICA o fluxo (status "published", vira o que atende ao vivo),
  // então precisa passar na mesma validação que publishFlow exige (início
  // definido, nós alcançáveis, sem beco sem saída, dentro do plano). Sem isto,
  // reverter para uma versão publicada antes das travas (ou sob um plano que
  // caiu) reativava um fluxo quebrado que o produto se recusa a publicar. O
  // grafo do snapshot é autoconsistente (ids originais), dá pra validar antes de
  // recriar os nós. A página já esconde o botão nesses casos; guarda de servidor.
  {
    const plan = await companyPlan(user.companyId);
    const snapFlow = { startNodeId: (snap.flow?.startNodeId as string | null) ?? null, fallback: String(snap.flow?.fallback ?? "") };
    if (validateFlow(snapFlow, snap.nodes, plan).length > 0) return;
  }
  // Recria os nós do snapshot (mapa de ids) e aponta o início — TUDO numa só
  // transação sob advisory lock por fluxo. Antes, apagar todos os nós e recriá-los
  // eram passos soltos: uma leitura concorrente (ou o runtime) podia pegar o fluxo
  // com o grafo pela metade/zerado; e o número de versão colidia com um publish
  // concorrente (índice (flow_id, version) não é único). Sob a trava, relê
  // publishedVersion já comitado e tudo vira junto. Mesmo padrão do publishFlow.
  const snapNodes = snap.nodes;
  const snapStart = snap.flow?.startNodeId as string | undefined;
  // Reverter precisa restaurar TAMBÉM os metadados do fluxo que o snapshot
  // congelou (nome, fallback, canais), não só o nó inicial e os nós. O runtime do
  // chatbot lê fallback e a ligação de canais da LINHA VIVA (não de um snapshot por
  // mensagem, diferente do agente de IA), então deixá-los sem reverter fazia o
  // rollback "restaurar a versão N" mas manter o fallback e os canais ATUAIS — o
  // fluxo revertido seguia atendendo nos canais errados / com o fallback errado.
  // Paridade com o que o publishFlow congela e com o updateFlowMeta grava.
  const snapName = typeof snap.flow?.name === "string" && snap.flow.name.trim() ? (snap.flow.name as string) : f.name;
  const snapFallback = snap.flow?.fallback === "ai" || snap.flow?.fallback === "human" ? (snap.flow.fallback as string) : f.fallback;
  const snapChannels = Array.isArray(snap.flow?.channels) ? (snap.flow.channels as string[]).filter((c) => CHANNEL_OPTIONS.includes(c as (typeof CHANNEL_OPTIONS)[number])) : f.channels;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`chatbot-flow-version:${f.id}`}, 0))`);
    await tx.delete(chatbotNodes).where(eq(chatbotNodes.flowId, f.id));
    const idMap = new Map<string, string>();
    let pos = 0;
    for (const n of snapNodes) {
      const [c] = await tx.insert(chatbotNodes).values({ companyId: f.companyId, flowId: f.id, kind: n.kind, title: n.title, message: n.message, action: n.action, position: pos++ }).returning({ id: chatbotNodes.id });
      idMap.set(n.id, c.id);
    }
    for (const n of snapNodes) {
      const newId = idMap.get(n.id)!;
      const options = (n.options ?? []).map((o) => ({ label: o.label, targetNodeId: o.targetNodeId ? idMap.get(o.targetNodeId) ?? null : null }));
      await tx.update(chatbotNodes).set({ options, nextNodeId: n.nextNodeId ? idMap.get(n.nextNodeId) ?? null : null }).where(eq(chatbotNodes.id, newId));
    }
    const [cur] = await tx.select({ publishedVersion: chatbotFlows.publishedVersion }).from(chatbotFlows).where(eq(chatbotFlows.id, f.id)).limit(1);
    const nextVersion = (cur?.publishedVersion ?? f.publishedVersion) + 1;
    await tx.update(chatbotFlows).set({ name: snapName, fallback: snapFallback, channels: snapChannels, startNodeId: snapStart ? idMap.get(snapStart) ?? null : null, status: "published", publishedVersion: nextVersion, hasUnpublishedChanges: false, updatedAt: new Date() }).where(eq(chatbotFlows.id, f.id));
    await tx.insert(chatbotFlowVersions).values({ companyId: f.companyId, flowId: f.id, version: nextVersion, snapshot: { ...snap, rolledBackFrom: version }, note: `Rollback para a versão ${version}`, publishedBy: user.id, publishedByName: user.name });
  });
  await logAudit(actor(user), { action: "chatbot_flow.rollback", targetType: "chatbot_flow", targetId: f.id, targetLabel: f.name, detail: `Reverteu o fluxo "${f.name}" para a versão ${version}` });
  revalidateFlow(f.id);
}
