"use server";

import { and, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { knowledgeCollections, knowledgeSources, knowledgeCollectionAgents, aiAgents, subscriptions } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { scanSensitive } from "@/lib/knowledge";
import { extractFromFile, extractFromUrl } from "@/lib/knowledge-extract";
import { PLANS } from "@/lib/billing";
import type { CurrentUser } from "@/lib/auth";
import type { PlanId } from "@/lib/billing";

const AI = "ai.view" as const;

// Tipos/tamanho aceitos no upload (extração real em knowledge-extract.ts).
const ALLOWED_EXT = ["pdf", "docx", "txt", "md", "csv"];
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

// Modelo de snapshot imutável (§1.7): o conhecimento EFETIVO (nota + fontes ready+
// enabled) é CONGELADO no snapshot do agente ao publicar — é o snapshot que o runtime
// usa ao vivo, não a base em tempo real. Indexar/editar/substituir/ligar-desligar/
// remover uma fonte, ou (des)atribuir/reescopar uma coleção, muda o que uma PRÓXIMA
// publicação levaria, mas o agente publicado segue respondendo com o snapshot antigo.
// Sem sinalizar, a tela do agente mostrava "Sem alterações pendentes" (verde) enquanto
// a base já divergia do que o agente responde — o gestor não tinha como saber que
// precisa republicar para a mudança da base valer ao vivo (mesma classe silenciosa de
// §2/§79). Acendemos o selo "Alterações não publicadas" já existente (o sinal canônico
// deste modelo) nos agentes publicados afetados, sem telas novas nem mexer no runtime.
// Só publicados (publishedVersion>0, não arquivados) e só quando ainda limpos, para não
// reescrever updatedAt à toa; um rascunho já sujo permanece sinalizado. É só um flag
// derivado de housekeeping (a ação do gestor na base já é auditada), então não audita.
async function flagAllCompanyAgentsStale(companyId: string) {
  await db
    .update(aiAgents)
    .set({ hasUnpublishedChanges: true, updatedAt: new Date() })
    .where(and(eq(aiAgents.companyId, companyId), gt(aiAgents.publishedVersion, 0), isNull(aiAgents.archivedAt), eq(aiAgents.hasUnpublishedChanges, false)));
}
async function flagOneAgentStale(companyId: string, agentId: string) {
  if (!agentId) return;
  await db
    .update(aiAgents)
    .set({ hasUnpublishedChanges: true, updatedAt: new Date() })
    .where(and(eq(aiAgents.id, agentId), eq(aiAgents.companyId, companyId), gt(aiAgents.publishedVersion, 0), isNull(aiAgents.archivedAt), eq(aiAgents.hasUnpublishedChanges, false)));
}
// Marca os agentes que consomem esta coleção: scope "tenant" = toda a empresa; scope
// "agents" = só os atribuídos. Lê o scope atual da coleção (pertencente ao tenant).
async function flagStaleByCollection(companyId: string, collectionId: string) {
  if (!collectionId) return;
  const [col] = await db.select({ scope: knowledgeCollections.scope }).from(knowledgeCollections).where(and(eq(knowledgeCollections.id, collectionId), eq(knowledgeCollections.companyId, companyId))).limit(1);
  if (!col) return;
  if (col.scope === "tenant") {
    await flagAllCompanyAgentsStale(companyId);
    return;
  }
  const links = await db.select({ agentId: knowledgeCollectionAgents.agentId }).from(knowledgeCollectionAgents).where(eq(knowledgeCollectionAgents.collectionId, collectionId));
  const ids = links.map((l) => l.agentId);
  if (ids.length === 0) return;
  await db
    .update(aiAgents)
    .set({ hasUnpublishedChanges: true, updatedAt: new Date() })
    .where(and(inArray(aiAgents.id, ids), gt(aiAgents.publishedVersion, 0), isNull(aiAgents.archivedAt), eq(aiAgents.hasUnpublishedChanges, false)));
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
  // Trocar o scope muda QUAIS agentes consomem a coleção. tenant->agents: os não
  // atribuídos deixam de consultá-la mas o snapshot deles ainda a embute (divergência);
  // agents->tenant: todos passam a consultá-la. A união das duas direções é "todos os
  // agentes da empresa", então sinalizamos todos quando o scope mudou de fato.
  if (scope !== c.scope) await flagAllCompanyAgentsStale(user.companyId);
  revalidateKb(id);
}

export async function deleteCollection(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const id = String(formData.get("id") ?? "");
  const c = await loadCollection(user, id);
  if (!c) return;
  // Sinaliza ANTES de apagar (os vínculos somem com a coleção): os agentes que a
  // consumiam têm o conteúdo dela embutido no snapshot ao vivo e precisam republicar.
  await flagStaleByCollection(user.companyId, id);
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

// Insere uma fonte que FALHOU na ingestão, com o motivo (spec 11.3).
async function insertFailedSource(
  user: CurrentUser,
  collectionId: string,
  values: { type: "file" | "link"; title: string; fileName?: string; sourceUrl?: string; sizeBytes?: number; content?: string; failReason: string },
) {
  await db.insert(knowledgeSources).values({
    companyId: user.companyId,
    collectionId,
    status: "failed",
    createdBy: user.id,
    content: "",
    ...values,
  });
}

export async function addLinkSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const c = await loadCollection(user, collectionId);
  const url = String(formData.get("url") ?? "").trim();
  let title = String(formData.get("title") ?? "").trim();
  // Conteúdo colado à mão é opcional (fallback); sem ele, lemos a página.
  let content = String(formData.get("content") ?? "").trim();
  if (!c || !/^https?:\/\//.test(url)) return;
  if (await atSourceCap(user)) return;
  if (!content) {
    const ex = await extractFromUrl(url);
    if (!ex.ok) {
      await insertFailedSource(user, collectionId, { type: "link", title: title || url, sourceUrl: url, failReason: ex.reason ?? "Não foi possível ler o link." });
      revalidateKb(collectionId);
      return;
    }
    content = ex.text;
    if (!title && ex.title) title = ex.title;
  }
  await insertSource(user, collectionId, { type: "link", title: title || url, sourceUrl: url, content });
  revalidateKb(collectionId);
}

// Upload real: lê o arquivo enviado, extrai o texto (PDF/DOCX/TXT/MD/CSV) e indexa.
// Mantém um fallback de texto colado (fileName + content) para compatibilidade.
export async function addFileSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const c = await loadCollection(user, collectionId);
  if (!c) return;
  if (await atSourceCap(user)) return;

  const file = formData.get("file");
  const hasFile = file && typeof file !== "string" && file.size > 0;

  let fileName = String(formData.get("fileName") ?? "").trim();
  let sizeBytes = 0;
  let content = String(formData.get("content") ?? "").trim();

  if (hasFile) {
    const f = file as File;
    fileName = fileName || f.name;
    sizeBytes = f.size;
    const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
    if (!ALLOWED_EXT.includes(ext)) {
      await insertFailedSource(user, collectionId, { type: "file", title: fileName, fileName, sizeBytes, failReason: "Tipo de arquivo não suportado. Aceitos: PDF, DOCX, TXT, MD, CSV." });
      revalidateKb(collectionId);
      return;
    }
    if (sizeBytes > MAX_BYTES) {
      await insertFailedSource(user, collectionId, { type: "file", title: fileName, fileName, sizeBytes, failReason: "Arquivo grande demais (máx. 10 MB)." });
      revalidateKb(collectionId);
      return;
    }
    const buf = Buffer.from(await f.arrayBuffer());
    const ex = await extractFromFile(fileName, buf);
    if (!ex.ok) {
      await insertFailedSource(user, collectionId, { type: "file", title: fileName, fileName, sizeBytes, failReason: ex.reason ?? "Não foi possível ler o arquivo." });
      revalidateKb(collectionId);
      return;
    }
    content = ex.text;
  } else {
    // Fallback: texto colado à mão (sem arquivo enviado).
    if (!fileName || !content) return;
    const ext = fileName.split(".").pop()?.toLowerCase() ?? "";
    if (!ALLOWED_EXT.includes(ext)) {
      await insertFailedSource(user, collectionId, { type: "file", title: fileName, fileName, content, sizeBytes: content.length, failReason: "Tipo de arquivo não suportado. Aceitos: PDF, DOCX, TXT, MD, CSV." });
      revalidateKb(collectionId);
      return;
    }
    sizeBytes = content.length;
  }

  await insertSource(user, collectionId, { type: "file", title: fileName, fileName, sizeBytes, content });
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
  // O gate de sensível vai TAMBÉM para o WHERE da escrita (RETURNING), não só na
  // leitura: entre o loadSource e aqui, um editSource/replaceSource concorrente pode
  // trocar o conteúdo por dado sensível NOVO (sensitiveFlagged=true, confirmed=false).
  // Sem a condição, o UPDATE marcaria "ready" (usável pela IA) esse conteúdo sensível
  // não confirmado pelo gestor — bypass do portão LGPD. Se virou sensível-não-confirmada
  // nesse meio, casa 0 linhas: não marca ready nem audita uma indexação que não vale.
  const indexed = await db
    .update(knowledgeSources)
    .set({ status: "ready", lastIndexedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(knowledgeSources.id, s.id), or(eq(knowledgeSources.sensitiveFlagged, false), eq(knowledgeSources.sensitiveConfirmed, true))))
    .returning({ id: knowledgeSources.id });
  if (!indexed[0]) {
    revalidateKb(s.collectionId);
    return;
  }
  await logAudit(actor(user), { action: "kb_source.index", targetType: "kb_source", targetId: s.id, targetLabel: s.title, detail: `Indexou a fonte "${s.title}"` });
  // A fonte entrou no conjunto efetivo (ready): os agentes que consomem a coleção
  // divergem do snapshot ao vivo até republicarem.
  await flagStaleByCollection(user.companyId, s.collectionId);
  revalidateKb(s.collectionId);
}

export async function confirmSensitive(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  // Só confirma (e só audita) na transição real false->true + RETURNING, como o
  // indexSource irmão. Sem o gate, um re-clique/POST repetido numa fonte já confirmada
  // gravava uma SEGUNDA "Confirmou o tratamento de dado sensível (LGPD)" na trilha —
  // uma confirmação de conformidade falsa/duplicada. O perdedor sai sem auditar.
  const confirmed = await db
    .update(knowledgeSources)
    .set({ sensitiveConfirmed: true, updatedAt: new Date() })
    .where(and(eq(knowledgeSources.id, s.id), eq(knowledgeSources.sensitiveConfirmed, false)))
    .returning({ id: knowledgeSources.id });
  if (!confirmed[0]) { revalidateKb(s.collectionId); return; }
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
  // Editar invalida o índice: vira "desatualizada" até reindexar. O conteúdo mudou,
  // então a confirmação de dado sensível anterior (sobre o texto antigo) não vale
  // mais — zera sensitiveConfirmed sempre. Antes, um edit que continuava sinalizado
  // MANTINHA a confirmação antiga, deixando dado sensível NOVO ser indexado sem nova
  // revisão do gestor (o gate de indexSource já estaria satisfeito). Se não houver
  // dado sensível, o gate nem se aplica; resetar é inócuo.
  await db.update(knowledgeSources).set({ title, content, status: "outdated", sensitiveFlagged: scan.flagged, sensitiveConfirmed: false, updatedAt: new Date() }).where(eq(knowledgeSources.id, s.id));
  // Se estava ready+enabled, ela ESTAVA no snapshot ao vivo e agora saiu do conjunto
  // efetivo (virou outdated): os agentes divergem até reindexar E republicar.
  if (s.status === "ready" && s.enabled) await flagStaleByCollection(user.companyId, s.collectionId);
  // Editar o conteúdo muda o que o agente responde ao paciente: registra na
  // auditoria como as irmãs (substituir/remover), senão a tela de Auditoria
  // perderia justamente a alteração do texto de uma fonte.
  await logAudit(actor(user), { action: "kb_source.edit", targetType: "kb_source", targetId: s.id, targetLabel: title, detail: `Editou a fonte "${title}" (reindexação pendente)${scan.flagged ? " · possível dado sensível" : ""}` });
  revalidateKb(s.collectionId);
}

export async function replaceSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  const content = String(formData.get("content") ?? "").trim();
  if (!content) return;
  // Reescaneia o conteúdo NOVO em busca de dado sensível e exige nova confirmação
  // (LGPD). Sem isto, substituir uma fonte benigna (sensitiveFlagged=false) por uma
  // com dado sensível NÃO reacendia a flag nem o gate — indexSource (que barra em
  // sensitiveFlagged && !sensitiveConfirmed) deixava passar, indexando dado sensível
  // no conhecimento do agente sem a revisão do gestor. Como todo o conteúdo mudou, a
  // confirmação anterior (do conteúdo antigo) não vale mais: zera sensitiveConfirmed.
  const scan = scanSensitive(content);
  // Incrementa a versão em SQL (não lê+1 em JS): duas substituições concorrentes da
  // mesma fonte liam o mesmo s.version e gravavam ambas N+1 — o contador colidia e o
  // log de auditoria afirmava a mesma "vN" para versões distintas. Com o incremento
  // atômico cada escrita avança o contador e RETURNING devolve a versão real gravada
  // para a trilha. (O conteúdo em si segue último-a-escrever, inerente a um campo único.)
  const [bumped] = await db
    .update(knowledgeSources)
    .set({ content, version: sql`${knowledgeSources.version} + 1`, status: "processing", sensitiveFlagged: scan.flagged, sensitiveConfirmed: false, updatedAt: new Date() })
    .where(eq(knowledgeSources.id, s.id))
    .returning({ version: knowledgeSources.version });
  await logAudit(actor(user), { action: "kb_source.replace", targetType: "kb_source", targetId: s.id, targetLabel: s.title, detail: `Substituiu o conteúdo de "${s.title}" (v${bumped?.version ?? s.version + 1})` });
  // Se estava ready+enabled, saiu do conjunto efetivo (virou processing): sinaliza os
  // agentes para republicarem depois de reindexar.
  if (s.status === "ready" && s.enabled) await flagStaleByCollection(user.companyId, s.collectionId);
  revalidateKb(s.collectionId);
}

export async function toggleSourceEnabled(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  const next = !s.enabled;
  // Habilitar/desabilitar uma fonte muda o que o agente usa ao responder o paciente
  // (desabilitar tira a fonte inteira do conhecimento do agente; reabilitar devolve):
  // uma mudança material e sensível (LGPD), tão auditável quanto editar/substituir/
  // remover — as irmãs registram JUSTAMENTE por isso ("muda o que o agente responde:
  // registra na auditoria"). Sem registro, a tela de Auditoria perdia essa alteração.
  // Além disso o flip era read-then-write cego (enabled: !s.enabled): condiciona ao
  // estado OBSERVADO (compare-and-set + RETURNING) para que um duplo clique/dois
  // cliques concorrentes não gravem DUAS trilhas de uma única transição real. Só o
  // vencedor audita; o perdedor enxerga o estado já trocado e sai sem reauditar.
  const flipped = await db
    .update(knowledgeSources)
    .set({ enabled: next, updatedAt: new Date() })
    .where(and(eq(knowledgeSources.id, s.id), eq(knowledgeSources.enabled, s.enabled)))
    .returning({ id: knowledgeSources.id });
  if (flipped[0]) {
    await logAudit(actor(user), {
      action: "kb_source.toggle",
      targetType: "kb_source",
      targetId: s.id,
      targetLabel: s.title,
      detail: next ? `Reativou a fonte "${s.title}" (o agente volta a usá-la).` : `Desativou a fonte "${s.title}" (o agente para de usá-la).`,
    });
    // Só uma fonte ready entra/sai do conjunto efetivo ao ligar/desligar; nesse caso o
    // snapshot ao vivo diverge até republicar. (Fonte não-ready já está fora; sem flag.)
    if (s.status === "ready") await flagStaleByCollection(user.companyId, s.collectionId);
  }
  revalidateKb(s.collectionId);
}

export async function deleteSource(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const s = await loadSource(user, String(formData.get("id") ?? ""));
  if (!s) return;
  // So audita quem de fato removeu a linha (DELETE ... RETURNING): sem o guard, um
  // duplo clique (a 2a chamada sobre uma fonte ja apagada) gravava uma SEGUNDA
  // "Removeu a fonte" na trilha. Espelha os deletes gated do app.
  const removed = await db.delete(knowledgeSources).where(eq(knowledgeSources.id, s.id)).returning({ id: knowledgeSources.id });
  if (!removed[0]) { revalidateKb(s.collectionId); return; }
  await logAudit(actor(user), { action: "kb_source.delete", targetType: "kb_source", targetId: s.id, targetLabel: s.title, detail: `Removeu a fonte "${s.title}"` });
  // Se estava ready+enabled, estava no snapshot ao vivo; removê-la faz os agentes
  // divergirem até republicar.
  if (s.status === "ready" && s.enabled) await flagStaleByCollection(user.companyId, s.collectionId);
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
  // So audita quando o vinculo de fato ENTROU: o insert e idempotente
  // (onConflictDoNothing pelo unico colecao+agente), mas sem checar o RETURNING a
  // auditoria gravava "Atribuiu a coleção ao agente" de novo a cada reatribuicao da
  // mesma dupla (re-selecao/duplo clique), sem nada mudar. Espelha o tagConversation.
  const linked = await db.insert(knowledgeCollectionAgents).values({ collectionId, agentId }).onConflictDoNothing().returning({ collectionId: knowledgeCollectionAgents.collectionId });
  if (linked[0]) {
    await logAudit(actor(user), { action: "kb_collection.assign", targetType: "kb_collection", targetId: collectionId, targetLabel: c.name, detail: `Atribuiu a coleção "${c.name}" ao agente "${ag[0].name}"` });
    // O agente passa a consultar a coleção, mas o snapshot ao vivo ainda não a embute:
    // sinaliza para republicar. (Só no vínculo que de fato entrou.)
    await flagOneAgentStale(user.companyId, agentId);
  }
  revalidateKb(collectionId);
}

export async function unassignCollectionAgent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, AI);
  const collectionId = String(formData.get("collectionId") ?? "");
  const agentId = String(formData.get("agentId") ?? "");
  const c = await loadCollection(user, collectionId);
  if (!c) return;
  // Desvincular uma coleção de um agente é tão material quanto vincular: o agente
  // PARA de usar aquele conhecimento ao responder o paciente. As irmãs (assign/edit/
  // replace/toggle/delete) auditam justamente porque "muda o que o agente responde";
  // sem isto, a tela de Auditoria registrava a atribuição mas PERDIA a remoção — uma
  // assimetria na trilha. DELETE ... RETURNING: só audita quando um vínculo de fato
  // saiu (duplo clique/POST repetido sobre um já desvinculado casa 0 linhas, sem
  // trilha falsa). O escopo vem de loadCollection (coleção é do tenant); o nome do
  // agente é só para o detalhe da trilha, por paridade com assignCollectionAgent.
  const ag = await db.select({ name: aiAgents.name }).from(aiAgents).where(and(eq(aiAgents.id, agentId), tenantFilter(user, aiAgents.companyId, aiAgents.clinicId))).limit(1);
  const removed = await db
    .delete(knowledgeCollectionAgents)
    .where(and(eq(knowledgeCollectionAgents.collectionId, collectionId), eq(knowledgeCollectionAgents.agentId, agentId)))
    .returning({ collectionId: knowledgeCollectionAgents.collectionId });
  if (removed[0]) {
    await logAudit(actor(user), { action: "kb_collection.unassign", targetType: "kb_collection", targetId: collectionId, targetLabel: c.name, detail: `Removeu a coleção "${c.name}" do agente${ag[0] ? ` "${ag[0].name}"` : ""} (o agente para de usá-la).` });
    // O snapshot ao vivo do agente ainda embute o conteúdo desta coleção; ele só para
    // de consultá-la de fato na próxima publicação. Sinaliza para republicar.
    await flagOneAgentStale(user.companyId, agentId);
  }
  revalidateKb(collectionId);
}
