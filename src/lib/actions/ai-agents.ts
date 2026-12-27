"use server";

import { and, eq, ne, or, inArray, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { aiAgents, aiAgentVersions, aiChannelAssignments, subscriptions, knowledgeCollections, knowledgeCollectionAgents, knowledgeSources, aiRoutingSettings } from "@/db/schema";
import { asDepth } from "@/lib/retrieval";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import {
  defaultFlows,
  templateByKey,
  planAllowsTool,
  planAllowsTier,
  validateForPublish,
  FLOW_KEYS,
  CHANNEL_OPTIONS,
  TOOL_CATALOG,
  type AgentConfigView,
} from "@/lib/ai-agents";
import { simulateTurn, type SandboxTurn } from "@/lib/ai-sandbox";
import type { CurrentUser } from "@/lib/auth";
import type { AiModelTier, AiAgentRole, AgentFlow } from "@/db/schema";
import type { PlanId } from "@/lib/billing";

const AI = "ai.view" as const;

// Plano da empresa (gating de ferramentas/tier). Sem assinatura → trata como o
// padrão de teste "profissional" (coerente com a página de assinatura).
async function companyPlan(companyId: string): Promise<PlanId> {
  const rows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  return (rows[0]?.plan as PlanId) ?? "profissional";
}

function revalidateAgents(id?: string) {
  revalidatePath("/ia/agentes");
  if (id) revalidatePath(`/ia/agentes/${id}`);
}

async function loadAgent(user: CurrentUser, id: string) {
  if (!id) return null;
  const rows = await db.select().from(aiAgents).where(and(eq(aiAgents.id, id), tenantFilter(user, aiAgents.companyId, aiAgents.clinicId))).limit(1);
  return rows[0] ?? null;
}

function touch(user: CurrentUser) {
  return { hasUnpublishedChanges: true, lastEditedBy: user.id, lastEditedByName: user.name, lastEditedAt: new Date(), updatedAt: new Date() };
}

// ---- criar / duplicar / renomear -------------------------------------------
export async function createAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const name = String(formData.get("name") ?? "").trim() || "Novo agente";
  const templateKey = String(formData.get("template") ?? "");
  const tpl = templateByKey[templateKey];
  const plan = await companyPlan(user.companyId);

  // Um template pode sugerir ferramentas; filtramos as que o plano não libera.
  const seedTools = (tpl?.seed.tools ?? ["handoff_human"]).filter((t) => planAllowsTool(plan, t));

  const [created] = await db
    .insert(aiAgents)
    .values({
      companyId: user.companyId,
      clinicId: user.clinicId,
      name,
      role: (tpl?.role ?? "reception") as AiAgentRole,
      status: "draft",
      tone: tpl?.seed.tone ?? "Cordial e objetivo",
      instructions: tpl?.seed.instructions ?? "",
      salesBehavior: tpl?.seed.salesBehavior ?? "",
      guardrails: tpl?.seed.guardrails ?? "",
      disclaimer: tpl?.seed.disclaimer ?? "",
      handoffWhen: tpl?.seed.handoffWhen ?? "",
      tools: seedTools,
      flows: defaultFlows(),
      channels: [],
      createdBy: user.id,
      lastEditedBy: user.id,
      lastEditedByName: user.name,
    })
    .returning({ id: aiAgents.id });

  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "ai_agent.create", targetType: "ai_agent", targetId: created.id, targetLabel: name, detail: `Criou o agente de IA "${name}"${tpl ? ` (modelo: ${tpl.title})` : ""}` });
  redirect(`/ia/agentes/${created.id}`);
}

export async function duplicateAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const src = await loadAgent(user, String(formData.get("id") ?? ""));
  if (!src) return;
  const [created] = await db
    .insert(aiAgents)
    .values({
      companyId: src.companyId,
      clinicId: src.clinicId,
      name: `${src.name} (cópia)`,
      role: src.role,
      status: "draft",
      tone: src.tone,
      instructions: src.instructions,
      salesBehavior: src.salesBehavior,
      guardrails: src.guardrails,
      disclaimer: src.disclaimer,
      handoffWhen: src.handoffWhen,
      handoffTarget: src.handoffTarget,
      afterHours: src.afterHours,
      modelTier: src.modelTier,
      perConversationLimit: src.perConversationLimit,
      discountCeilingPct: src.discountCeilingPct,
      knowledgeNote: src.knowledgeNote,
      channels: [], // cópia não herda canais (evita dois agentes no mesmo canal)
      tools: src.tools,
      flows: src.flows,
      createdBy: user.id,
      lastEditedBy: user.id,
      lastEditedByName: user.name,
    })
    .returning({ id: aiAgents.id });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "ai_agent.duplicate", targetType: "ai_agent", targetId: created.id, targetLabel: src.name, detail: `Duplicou o agente "${src.name}"` });
  redirect(`/ia/agentes/${created.id}`);
}

export async function renameAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const a = await loadAgent(user, id);
  if (!a || !name) return;
  await db.update(aiAgents).set({ name, ...touch(user) }).where(eq(aiAgents.id, id));
  revalidateAgents(id);
}

// ---- editor: salvar rascunho -----------------------------------------------
export async function updateAgentConfig(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const a = await loadAgent(user, id);
  if (!a) return;
  const plan = await companyPlan(user.companyId);

  const role = (["reception", "sales", "follow_up", "support"].includes(String(formData.get("role"))) ? String(formData.get("role")) : a.role) as AiAgentRole;
  const tierRaw = String(formData.get("modelTier") ?? a.modelTier) as AiModelTier;
  const modelTier: AiModelTier = planAllowsTier(plan, tierRaw) ? tierRaw : "balanced";
  const perRaw = parseInt(String(formData.get("perConversationLimit") ?? ""), 10);
  const perConversationLimit = Number.isFinite(perRaw) && perRaw > 0 ? Math.min(perRaw, 200) : a.perConversationLimit;
  // §1 — teto de desconto do agente (0–100%). Fora da faixa mantém o valor atual.
  const discRaw = parseInt(String(formData.get("discountCeilingPct") ?? ""), 10);
  const discountCeilingPct = Number.isFinite(discRaw) && discRaw >= 0 ? Math.min(discRaw, 100) : a.discountCeilingPct;

  const channels = CHANNEL_OPTIONS.filter((c) => formData.getAll("channels").includes(c));
  const flows: AgentFlow[] = FLOW_KEYS.map((key) => ({
    key,
    enabled: formData.getAll("flowEnabled").includes(key),
    instructions: String(formData.get(`flow_${key}`) ?? "").trim(),
  }));

  await db
    .update(aiAgents)
    .set({
      role,
      tone: String(formData.get("tone") ?? a.tone).trim() || a.tone,
      instructions: String(formData.get("instructions") ?? "").trim(),
      salesBehavior: String(formData.get("salesBehavior") ?? "").trim(),
      guardrails: String(formData.get("guardrails") ?? "").trim(),
      disclaimer: String(formData.get("disclaimer") ?? "").trim(),
      handoffWhen: String(formData.get("handoffWhen") ?? "").trim(),
      handoffTarget: String(formData.get("handoffTarget") ?? a.handoffTarget).trim() || a.handoffTarget,
      afterHours: String(formData.get("afterHours") ?? "").trim(),
      modelTier,
      perConversationLimit,
      discountCeilingPct,
      knowledgeNote: String(formData.get("knowledgeNote") ?? "").trim(),
      channels,
      flows,
      ...touch(user),
    })
    .where(eq(aiAgents.id, id));
  revalidateAgents(id);
}

// Ligar/desligar uma ferramenta (respeitando o plano; least privilege).
export async function toggleTool(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const tool = String(formData.get("tool") ?? "");
  const a = await loadAgent(user, id);
  if (!a || !TOOL_CATALOG.some((t) => t.key === tool)) return;
  const plan = await companyPlan(user.companyId);
  const on = a.tools.includes(tool);
  if (!on && !planAllowsTool(plan, tool)) return; // além do plano: não habilita
  const next = on ? a.tools.filter((t) => t !== tool) : [...a.tools, tool];
  await db.update(aiAgents).set({ tools: next, ...touch(user) }).where(eq(aiAgents.id, id));
  if (!on) {
    await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "ai_agent.tool_grant", targetType: "ai_agent", targetId: id, targetLabel: a.name, detail: `Concedeu a ferramenta "${tool}" ao agente "${a.name}"` });
  }
  revalidateAgents(id);
}

// ---- pausar / retomar / arquivar / excluir ---------------------------------
export async function pauseAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const a = await loadAgent(user, id);
  if (!a) return;
  // Transicao condicionada a uma MUDANCA real de status (ne "paused" + RETURNING): o
  // status lido e anterior a escrita. Sem o gate, um duplo clique em "Pausar" - ou
  // pausar um agente ja arquivado (archiveAgent ja deixa status="paused") - gravava
  // uma trilha "Pausou o agente" falsa sem nada mudar. Espelha pauseFlow (chatbot).
  const paused = await db
    .update(aiAgents)
    .set({ status: "paused", updatedAt: new Date() })
    .where(and(eq(aiAgents.id, id), ne(aiAgents.status, "paused")))
    .returning({ id: aiAgents.id });
  if (!paused[0]) { revalidateAgents(id); return; }
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "ai_agent.pause", targetType: "ai_agent", targetId: id, targetLabel: a.name, detail: `Pausou o agente "${a.name}"` });
  revalidateAgents(id);
}

export async function resumeAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const a = await loadAgent(user, id);
  if (!a) return;
  if (a.archivedAt) return; // arquivar é terminal: retomar não ressuscita um agente arquivado
  // Retomar = tirar da pausa: vai para "publicado" se já houve publicação (volta ao
  // ar), senão volta a "rascunho" (ainda não atende). Condicionado a estar REALMENTE
  // pausado (eq status "paused" + isNull(archivedAt) + RETURNING), espelhando o gate de
  // pauseAgent: sem ele, um duplo clique — ou retomar um agente que já não estava
  // pausado — fazia uma escrita à toa e, com a auditoria abaixo, gravaria uma trilha
  // "Retomou o agente" falsa sem nada mudar de fato. O perdedor casa 0 linhas e sai sem
  // auditar. O isNull(archivedAt) na própria escrita fecha a janela entre o load e o
  // update (um arquivamento concorrente não pode ser "retomado").
  const status: "published" | "draft" = a.publishedVersion > 0 ? "published" : "draft";
  const resumed = await db
    .update(aiAgents)
    .set({ status, updatedAt: new Date() })
    .where(and(eq(aiAgents.id, id), eq(aiAgents.status, "paused"), isNull(aiAgents.archivedAt)))
    .returning({ id: aiAgents.id });
  if (!resumed[0]) { revalidateAgents(id); return; }
  // Retomar um agente é tão auditável quanto pausá-lo (simetria com pauseAgent): a
  // trilha precisa registrar quando um agente voltou a atender pacientes. A mensagem
  // diz se ele voltou AO AR ou apenas a rascunho, para a trilha não sugerir que um
  // rascunho passou a atender.
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "ai_agent.resume",
      targetType: "ai_agent",
      targetId: id,
      targetLabel: a.name,
      detail:
        status === "published"
          ? `Retomou o agente "${a.name}" (voltou ao ar)`
          : `Retomou o agente "${a.name}" (continua como rascunho, ainda não atende pacientes)`,
    },
  );
  revalidateAgents(id);
}

export async function archiveAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const a = await loadAgent(user, id);
  if (!a) return;
  // Desconecta de verdade de qualquer canal que o usava — a confirmação promete
  // "desconectado de todos os canais", então a cobertura não pode ficar apontando
  // para um agente arquivado. A janela afetada volta a "sem definição" (cai para a
  // fila humana, a lacuna fica à vista em /ia/canais), nunca uma cobertura que
  // parece de IA mas roda sem agente. O arquivamento do agente e os DOIS resets de
  // canal (business + after) ficam na MESMA transação: eram três UPDATEs soltos, e
  // uma falha entre eles deixava o agente arquivado com um canal ainda em modo
  // "ai_agent" apontando para ele — exatamente a cobertura-fantasma que este passo
  // existe para eliminar.
  //
  // Arquivamento condicionado a AINDA não estar arquivado (isNull(archivedAt) +
  // RETURNING), como pauseAgent/deleteAgent: o archivedAt lido é anterior à escrita.
  // Sem o gate, um 2o "Arquivar" (duplo clique através do diálogo de confirmação)
  // SOBRESCREVIA o archivedAt com um carimbo mais recente E gravava uma 2a trilha
  // "Arquivou o agente" para uma única ação. Só o 1o arquivamento reseta os canais e
  // audita; o 2o vê 0 linhas e desiste (os resets de canal já seriam no-ops de todo
  // jeito, pois nenhum canal ainda aponta para o agente arquivado).
  const stamp = { updatedAt: new Date(), updatedBy: user.id, updatedByName: user.name };
  const archived = await db.transaction(async (tx) => {
    const done = await tx
      .update(aiAgents)
      .set({ status: "paused", archivedAt: new Date(), channels: [], updatedAt: new Date() })
      .where(and(eq(aiAgents.id, id), isNull(aiAgents.archivedAt)))
      .returning({ id: aiAgents.id });
    if (done.length === 0) return false;
    await tx
      .update(aiChannelAssignments)
      .set({ businessMode: "unassigned", businessAgentId: null, ...stamp })
      .where(and(eq(aiChannelAssignments.companyId, user.companyId), eq(aiChannelAssignments.businessAgentId, id)));
    await tx
      .update(aiChannelAssignments)
      .set({ afterMode: "unassigned", afterAgentId: null, ...stamp })
      .where(and(eq(aiChannelAssignments.companyId, user.companyId), eq(aiChannelAssignments.afterAgentId, id)));
    return true;
  });
  if (!archived) {
    revalidatePath("/ia/agentes");
    revalidatePath("/ia/canais");
    return;
  }
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "ai_agent.archive", targetType: "ai_agent", targetId: id, targetLabel: a.name, detail: `Arquivou o agente "${a.name}"` });
  revalidatePath("/ia/agentes");
  revalidatePath("/ia/canais");
}

export async function deleteAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const a = await loadAgent(user, id);
  if (!a) return;
  // A FK dos canais é ON DELETE SET NULL: sem este passo, excluir zeraria o
  // agent_id mas deixaria o modo "ai_agent" — uma cobertura que exige agente e
  // não tem. Reseta a janela para "sem definição" ANTES do delete (depois não dá
  // para achar por agent_id), coerente com o arquivar. Os dois resets de canal e o
  // delete ficam na MESMA transação: eram escritas soltas, e uma falha entre o
  // reset e o delete (ou entre os dois resets) deixava a cobertura inconsistente —
  // um canal em modo "ai_agent" sem agente (via SET NULL) ou com um reset parcial.
  const stamp = { updatedAt: new Date(), updatedBy: user.id, updatedByName: user.name };
  await db.transaction(async (tx) => {
    await tx
      .update(aiChannelAssignments)
      .set({ businessMode: "unassigned", businessAgentId: null, ...stamp })
      .where(and(eq(aiChannelAssignments.companyId, user.companyId), eq(aiChannelAssignments.businessAgentId, id)));
    await tx
      .update(aiChannelAssignments)
      .set({ afterMode: "unassigned", afterAgentId: null, ...stamp })
      .where(and(eq(aiChannelAssignments.companyId, user.companyId), eq(aiChannelAssignments.afterAgentId, id)));
    await tx.delete(aiAgents).where(eq(aiAgents.id, id));
  });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "ai_agent.delete", targetType: "ai_agent", targetId: id, targetLabel: a.name, detail: `Excluiu o agente "${a.name}"` });
  revalidatePath("/ia/canais");
  redirect("/ia/agentes");
}

// ---- publicar / rollback ----------------------------------------------------
function configView(a: typeof aiAgents.$inferSelect): AgentConfigView {
  return { role: a.role, instructions: a.instructions, disclaimer: a.disclaimer, handoffWhen: a.handoffWhen, tools: a.tools, knowledgeNote: a.knowledgeNote };
}

export async function publishAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const a = await loadAgent(user, id);
  if (!a) return;
  if (a.archivedAt) return; // arquivar é terminal: não republica um agente arquivado (ressuscitaria como atribuível)
  // Defesa em profundidade: nunca publica se a validação encontra bloqueios.
  if (validateForPublish(configView(a)).length > 0) return;

  // Congela no snapshot o conhecimento EFETIVO (nota inline + conteúdo das fontes
  // ativas das coleções do agente). É isso que faz os documentos enviados à base
  // chegarem ao agente AO VIVO — sem isso, só o sandbox os via. Reeditar a base
  // exige republicar o agente (modelo de snapshot imutável, §1.7).
  const knowledge = await effectiveKnowledge(a.companyId, a.id, a.knowledgeNote);
  // Serializa publicações concorrentes do MESMO agente (advisory lock por agente):
  // version = publishedVersion+1 era read-then-insert SEM trava e o índice
  // (agent_id, version) NÃO é único — dois cliques em "Publicar" gravavam DUAS
  // entradas com o mesmo número de versão; e o insert do snapshot + o update do
  // ponteiro ficavam fora de transação (uma falha no meio deixava versão órfã). Sob
  // a trava, o 2o relê publishedVersion já comitado e recebe o próximo número; o
  // snapshot e o ponteiro do agente viram juntos.
  const version = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai-agent-version:${a.id}`}, 0))`);
    const [cur] = await tx.select({ publishedVersion: aiAgents.publishedVersion }).from(aiAgents).where(eq(aiAgents.id, id)).limit(1);
    const v = (cur?.publishedVersion ?? a.publishedVersion) + 1;
    await tx.insert(aiAgentVersions).values({
      companyId: a.companyId,
      agentId: a.id,
      version: v,
      snapshot: { ...snapshotOf(a), knowledgeNote: knowledge },
      note: v === 1 ? "Primeira publicação" : "Publicação de alteração",
      publishedBy: user.id,
      publishedByName: user.name,
    });
    await tx.update(aiAgents).set({ status: "published", publishedVersion: v, hasUnpublishedChanges: false, updatedAt: new Date() }).where(eq(aiAgents.id, id));
    return v;
  });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "ai_agent.publish", targetType: "ai_agent", targetId: id, targetLabel: a.name, detail: `Publicou o agente "${a.name}" (versão ${version})` });
  revalidateAgents(id);
}

export async function rollbackAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const version = parseInt(String(formData.get("version") ?? ""), 10);
  const a = await loadAgent(user, id);
  if (!a || !Number.isFinite(version)) return;
  if (a.archivedAt) return; // arquivar é terminal: rollback re-publica, não ressuscita um agente arquivado
  const verRows = await db.select().from(aiAgentVersions).where(and(eq(aiAgentVersions.agentId, id), eq(aiAgentVersions.version, version))).limit(1);
  const snap = verRows[0]?.snapshot as Record<string, unknown> | undefined;
  if (!snap) return;

  // Reverter RE-PUBLICA esta versão (status "published", vira o snapshot ao
  // vivo), então precisa passar na mesma validação que publishAgent exige. Sem
  // isto, reverter para uma versão publicada antes destas travas existirem (ou
  // editada no banco) reativava um agente sem instruções, sem disclaimer, com
  // ferramenta sensível e sem handoff, etc. A página já esconde o botão nesses
  // casos; esta é a guarda de servidor (defesa em profundidade, como publish).
  const snapView: AgentConfigView = {
    role: snap.role as AiAgentRole,
    instructions: String(snap.instructions ?? ""),
    disclaimer: String(snap.disclaimer ?? ""),
    handoffWhen: String(snap.handoffWhen ?? ""),
    tools: (snap.tools as string[]) ?? [],
    knowledgeNote: String(snap.knowledgeNote ?? ""),
  };
  if (validateForPublish(snapView).length > 0) return;

  // Mesma serialização do publishAgent: advisory lock por agente + relê
  // publishedVersion sob a trava, e update do agente + insert da nova versão juntos
  // na mesma transação (o índice (agent_id, version) não é único; sem a trava um
  // rollback concorrente com um publish gravaria números de versão iguais).
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai-agent-version:${a.id}`}, 0))`);
    const [cur] = await tx.select({ publishedVersion: aiAgents.publishedVersion }).from(aiAgents).where(eq(aiAgents.id, id)).limit(1);
    const nextVersion = (cur?.publishedVersion ?? a.publishedVersion) + 1;
    await tx.update(aiAgents).set({
      role: snap.role as AiAgentRole,
      tone: String(snap.tone ?? a.tone),
      instructions: String(snap.instructions ?? ""),
      salesBehavior: String(snap.salesBehavior ?? ""),
      guardrails: String(snap.guardrails ?? ""),
      disclaimer: String(snap.disclaimer ?? ""),
      handoffWhen: String(snap.handoffWhen ?? ""),
      handoffTarget: String(snap.handoffTarget ?? a.handoffTarget),
      afterHours: String(snap.afterHours ?? ""),
      modelTier: snap.modelTier as AiModelTier,
      perConversationLimit: Number(snap.perConversationLimit ?? a.perConversationLimit),
      // Reverte TAMBÉM o teto de desconto na linha viva. O runtime lê o teto do
      // SNAPSHOT (correto após o rollback), mas se a linha viva não for revertida,
      // o editor de rascunho segue mostrando o teto ANTIGO (pré-rollback) e uma
      // publicação seguinte recongelaria esse teto não revertido — reintroduzindo
      // em silêncio um limite de desconto mais arriscado que o usuário achou que
      // havia desfeito. Paridade com os demais campos restaurados aqui.
      discountCeilingPct: typeof snap.discountCeilingPct === "number" ? snap.discountCeilingPct : a.discountCeilingPct,
      knowledgeNote: String(snap.knowledgeNote ?? ""),
      channels: (snap.channels as string[]) ?? [],
      tools: (snap.tools as string[]) ?? [],
      flows: (snap.flows as AgentFlow[]) ?? [],
      status: "published",
      publishedVersion: nextVersion,
      hasUnpublishedChanges: false,
      updatedAt: new Date(),
    }).where(eq(aiAgents.id, id));
    // Nova entrada de versão registrando o rollback (auditável).
    await tx.insert(aiAgentVersions).values({ companyId: a.companyId, agentId: id, version: nextVersion, snapshot: { ...snap, rolledBackFrom: version }, note: `Rollback para a versão ${version}`, publishedBy: user.id, publishedByName: user.name });
  });
  await logAudit({ id: user.id, name: user.name, companyId: user.companyId }, { action: "ai_agent.rollback", targetType: "ai_agent", targetId: id, targetLabel: a.name, detail: `Reverteu o agente "${a.name}" para a versão ${version}` });
  revalidateAgents(id);
}

function snapshotOf(a: typeof aiAgents.$inferSelect): Record<string, unknown> {
  return {
    role: a.role, tone: a.tone, instructions: a.instructions, salesBehavior: a.salesBehavior,
    guardrails: a.guardrails, disclaimer: a.disclaimer, handoffWhen: a.handoffWhen, handoffTarget: a.handoffTarget,
    afterHours: a.afterHours, modelTier: a.modelTier, perConversationLimit: a.perConversationLimit,
    knowledgeNote: a.knowledgeNote, channels: a.channels, tools: a.tools, flows: a.flows,
    discountCeilingPct: a.discountCeilingPct,
  };
}

// ---- sandbox (dry-run; nenhum efeito real) ---------------------------------
// Chamada a partir do componente cliente do construtor. Usa a config de RASCUNHO
// atual do agente. Nunca executa ação real nem envia mensagem a paciente.
export async function simulateAgentTurn(agentId: string, message: string): Promise<SandboxTurn | null> {
  const user = await requireUser();
  await assertCap(user, AI);
  const a = await loadAgent(user, agentId);
  if (!a) return null;
  // Conhecimento efetivo do agente: a nota inline + o conteúdo das fontes ativas
  // das coleções que ele pode usar (atribuídas a ele, ou de escopo "toda a empresa").
  const knowledge = await effectiveKnowledge(user.companyId, agentId, a.knowledgeNote);
  // Mesma profundidade de recuperação do runtime ao vivo, para o sandbox refletir o real.
  const rs = await db.select({ retrievalDepth: aiRoutingSettings.retrievalDepth }).from(aiRoutingSettings).where(eq(aiRoutingSettings.companyId, user.companyId)).limit(1);
  return simulateTurn(
    { role: a.role, instructions: a.instructions, disclaimer: a.disclaimer, guardrails: a.guardrails, handoffWhen: a.handoffWhen, tools: a.tools, knowledgeNote: knowledge },
    String(message ?? "").slice(0, 500),
    asDepth(rs[0]?.retrievalDepth),
  );
}

// Junta a nota inline com as fontes ativas (ready+enabled) das coleções que o
// agente pode usar: scope "tenant" (toda a empresa) ou atribuídas a este agente.
async function effectiveKnowledge(companyId: string, agentId: string, note: string): Promise<string> {
  const assigned = await db
    .select({ id: knowledgeCollections.id })
    .from(knowledgeCollections)
    .leftJoin(knowledgeCollectionAgents, eq(knowledgeCollectionAgents.collectionId, knowledgeCollections.id))
    .where(and(eq(knowledgeCollections.companyId, companyId), or(eq(knowledgeCollections.scope, "tenant"), eq(knowledgeCollectionAgents.agentId, agentId))));
  const ids = [...new Set(assigned.map((r) => r.id))];
  let extra = "";
  if (ids.length > 0) {
    const srcs = await db.select({ content: knowledgeSources.content, status: knowledgeSources.status, enabled: knowledgeSources.enabled }).from(knowledgeSources).where(and(inArray(knowledgeSources.collectionId, ids), eq(knowledgeSources.status, "ready"), eq(knowledgeSources.enabled, true)));
    extra = srcs.map((s) => s.content).join("\n");
  }
  return [note, extra].filter((s) => s.trim()).join("\n").trim();
}
