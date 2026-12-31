// §14.4 Funis e etapas (servidor, NÃO "use server"): leitura dos funis e etapas no
// escopo da empresa, resolução das etapas de um funil para o board e mapa de
// rótulos/cores por chave de etapa para a lista de contatos.
import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { pipelines, pipelineStages, patients } from "@/db/schema";
import type { Pipeline, PipelineStage } from "@/db/schema";
import { colorBadge } from "@/lib/pipelines";
import type { CurrentUser } from "@/lib/auth";

export async function listPipelines(user: CurrentUser, opts: { includeArchived?: boolean } = {}): Promise<Pipeline[]> {
  const conds = [eq(pipelines.companyId, user.companyId)];
  if (!opts.includeArchived) conds.push(isNull(pipelines.archivedAt));
  return db.select().from(pipelines).where(and(...conds)).orderBy(asc(pipelines.sortOrder), asc(pipelines.createdAt));
}

export async function getDefaultPipeline(user: CurrentUser): Promise<Pipeline | null> {
  const [p] = await db
    .select()
    .from(pipelines)
    .where(and(eq(pipelines.companyId, user.companyId), eq(pipelines.isDefault, true)))
    .limit(1);
  if (p) return p;
  // Degrada para o primeiro funil, caso o padrão não exista por algum motivo.
  const [first] = await db.select().from(pipelines).where(eq(pipelines.companyId, user.companyId)).orderBy(asc(pipelines.sortOrder)).limit(1);
  return first ?? null;
}

// Chave da etapa de ENTRADA do funil padrão da empresa, para contatos criados por
// canais públicos (captação de leads, agendamento online) que não têm um usuário
// logado. Garante que o lead caia numa etapa REAL e visível no board — nunca numa
// chave órfã (ex.: "lead") que a empresa renomeou/arquivou e que sumiria da tela.
// Preferência: primeira etapa ATIVA do tipo "open"; senão a primeira etapa ativa;
// se o funil não tiver etapas, degrada para "lead" (comportamento antigo).
export async function defaultIntakeStageKey(companyId: string): Promise<string> {
  const [def] = await db
    .select({ id: pipelines.id })
    .from(pipelines)
    .where(and(eq(pipelines.companyId, companyId), eq(pipelines.isDefault, true), isNull(pipelines.archivedAt)))
    .limit(1);
  let pipeId = def?.id;
  if (!pipeId) {
    const [first] = await db
      .select({ id: pipelines.id })
      .from(pipelines)
      .where(and(eq(pipelines.companyId, companyId), isNull(pipelines.archivedAt)))
      .orderBy(asc(pipelines.sortOrder), asc(pipelines.createdAt))
      .limit(1);
    pipeId = first?.id;
  }
  if (!pipeId) return "lead";
  const stages = await db
    .select({ key: pipelineStages.key, kind: pipelineStages.kind })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.companyId, companyId), eq(pipelineStages.pipelineId, pipeId), isNull(pipelineStages.archivedAt)))
    .orderBy(asc(pipelineStages.sortOrder), asc(pipelineStages.createdAt));
  if (stages.length === 0) return "lead";
  const open = stages.find((s) => s.kind === "open");
  return (open ?? stages[0]).key;
}

// Valida que um destino de captação configurado (funil + chave de etapa) ainda
// existe e está ATIVO naquele funil para a empresa. Usado pelo canal público (sem
// usuário logado) antes de cair um lead num destino escolhido — se o funil/etapa foi
// arquivado/removido depois de configurado, devolve false e o chamador degrada para
// o padrão, nunca criando o contato numa etapa órfã.
export async function resolveLeadTarget(companyId: string, pipelineId: string, stageKey: string): Promise<boolean> {
  const [pipe] = await db
    .select({ id: pipelines.id })
    .from(pipelines)
    .where(and(eq(pipelines.id, pipelineId), eq(pipelines.companyId, companyId), isNull(pipelines.archivedAt)))
    .limit(1);
  if (!pipe) return false;
  const [stage] = await db
    .select({ key: pipelineStages.key })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.companyId, companyId), eq(pipelineStages.pipelineId, pipelineId), eq(pipelineStages.key, stageKey), isNull(pipelineStages.archivedAt)))
    .limit(1);
  return Boolean(stage);
}

export async function listStages(user: CurrentUser, pipelineId: string, opts: { activeOnly?: boolean } = {}): Promise<PipelineStage[]> {
  const conds = [eq(pipelineStages.companyId, user.companyId), eq(pipelineStages.pipelineId, pipelineId)];
  if (opts.activeOnly) conds.push(isNull(pipelineStages.archivedAt));
  return db.select().from(pipelineStages).where(and(...conds)).orderBy(asc(pipelineStages.sortOrder), asc(pipelineStages.createdAt));
}

// Quantos contatos (não arquivados) há em cada chave de etapa do funil.
export async function stageCounts(user: CurrentUser, pipelineId: string, isDefault: boolean): Promise<Map<string, number>> {
  // Contatos do funil: os do pipelineId e, no padrão, também os sem funil (null).
  const pipeCond = isDefault
    ? sql`(${patients.pipelineId} = ${pipelineId} OR ${patients.pipelineId} IS NULL)`
    : eq(patients.pipelineId, pipelineId);
  const rows = await db
    .select({ stage: patients.stage, n: sql<number>`count(*)::int` })
    .from(patients)
    .where(and(eq(patients.companyId, user.companyId), isNull(patients.archivedAt), ne(patients.lgpdStatus, "anonymized"), pipeCond))
    .groupBy(patients.stage);
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.stage, r.n);
  return m;
}

// Etapas ATIVAS de UM funil específico (chave → tipo) — para validar uma transição
// no funil REAL do contato. As chaves são únicas POR FUNIL, não por empresa (todo
// funil novo nasce com "entrada"), então validar contra a empresa inteira aceitaria
// uma chave que só existe em OUTRO funil e deixaria o cartão órfão no board — o mesmo
// invariante "nunca uma chave órfã" que resolveLeadTarget/defaultIntakeStageKey/
// archiveStage protegem. Devolve também o kind de cada etapa para a regra do motivo
// de perda (§6.2), numa única leitura (sem um SELECT separado para o kind do destino).
export async function activeStagesForPipeline(companyId: string, pipelineId: string): Promise<Map<string, string>> {
  const rows = await db
    .select({ key: pipelineStages.key, kind: pipelineStages.kind })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.companyId, companyId), eq(pipelineStages.pipelineId, pipelineId), isNull(pipelineStages.archivedAt)));
  const m = new Map<string, string>();
  for (const r of rows) m.set(r.key, r.kind);
  return m;
}

// Mapa chave-da-etapa → { label, badge } para rotular cartões em qualquer tela,
// mesmo etapas arquivadas (um contato pode ainda estar numa etapa antiga).
export async function stageLabelMap(user: CurrentUser): Promise<Map<string, { label: string; badge: string }>> {
  const rows = await db
    .select({ key: pipelineStages.key, label: pipelineStages.label, color: pipelineStages.color })
    .from(pipelineStages)
    .where(eq(pipelineStages.companyId, user.companyId));
  const m = new Map<string, { label: string; badge: string }>();
  for (const r of rows) if (!m.has(r.key)) m.set(r.key, { label: r.label, badge: colorBadge(r.color) });
  return m;
}
