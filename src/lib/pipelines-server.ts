// §14.4 Funis e etapas (servidor, NÃO "use server"): leitura dos funis e etapas no
// escopo da empresa, resolução das etapas de um funil para o board e mapa de
// rótulos/cores por chave de etapa para a lista de contatos.
import { and, asc, eq, isNull, sql } from "drizzle-orm";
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
    .where(and(eq(patients.companyId, user.companyId), isNull(patients.archivedAt), pipeCond))
    .groupBy(patients.stage);
  const m = new Map<string, number>();
  for (const r of rows) m.set(r.stage, r.n);
  return m;
}

// Conjunto de chaves de etapa ATIVAS da empresa — para validar uma transição de
// etapa (um cartão só vai para uma etapa que existe e não está arquivada).
export async function activeStageKeys(user: CurrentUser): Promise<Set<string>> {
  const rows = await db
    .select({ key: pipelineStages.key })
    .from(pipelineStages)
    .where(and(eq(pipelineStages.companyId, user.companyId), isNull(pipelineStages.archivedAt)));
  return new Set(rows.map((r) => r.key));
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
