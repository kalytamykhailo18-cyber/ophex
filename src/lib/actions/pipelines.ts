"use server";

import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { pipelines, pipelineStages, patients } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isStageKind, isPaletteColor, slugifyStageKey } from "@/lib/pipelines";
import { listStages } from "@/lib/pipelines-server";
import type { CurrentUser } from "@/lib/auth";

const CFG = "/configuracoes/funil";
const ret = (pipelineId?: string, extra?: string) =>
  redirect(`${CFG}${pipelineId ? `?p=${pipelineId}` : ""}${extra ? `${pipelineId ? "&" : "?"}${extra}` : ""}`);

const text = (fd: FormData, k: string, max = 200) => String(fd.get(k) ?? "").trim().slice(0, max);

// Confirma que o funil é da empresa e devolve seus dados.
async function ownedPipeline(user: CurrentUser, id: string) {
  const [p] = await db.select().from(pipelines).where(and(eq(pipelines.id, id), eq(pipelines.companyId, user.companyId))).limit(1);
  return p ?? null;
}
async function ownedStage(user: CurrentUser, id: string) {
  const [s] = await db.select().from(pipelineStages).where(and(eq(pipelineStages.id, id), eq(pipelineStages.companyId, user.companyId))).limit(1);
  return s ?? null;
}
async function uniqueStageKey(user: CurrentUser, pipelineId: string, label: string): Promise<string> {
  const base = slugifyStageKey(label) || "etapa";
  const rows = await db.select({ key: pipelineStages.key }).from(pipelineStages).where(and(eq(pipelineStages.companyId, user.companyId), eq(pipelineStages.pipelineId, pipelineId)));
  const taken = new Set(rows.map((r) => r.key));
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

// ---- Funis -----------------------------------------------------------------
export async function createPipeline(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const name = text(formData, "name", 80);
  if (!name) return ret(undefined, "err=name");
  const [maxRow] = await db.select({ m: sql<number>`coalesce(max(${pipelines.sortOrder}),0)::int` }).from(pipelines).where(eq(pipelines.companyId, user.companyId));
  const [created] = await db.insert(pipelines).values({ companyId: user.companyId, name, sortOrder: (maxRow?.m ?? 0) + 1 }).returning({ id: pipelines.id });
  // Um funil novo nasce com uma etapa de entrada, para não ficar vazio.
  await db.insert(pipelineStages).values({ companyId: user.companyId, pipelineId: created.id, key: "entrada", label: "Entrada", color: "sky", kind: "open", sortOrder: 1 });
  await logAudit(user, { action: "pipeline.create", targetType: "pipeline", targetId: created.id, targetLabel: name, detail: `Criou o funil "${name}".` });
  revalidatePath(CFG);
  ret(created.id);
}

export async function renamePipeline(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const p = await ownedPipeline(user, id);
  if (!p) return;
  const name = text(formData, "name", 80);
  if (!name) return ret(id, "err=name");
  await db.update(pipelines).set({ name }).where(eq(pipelines.id, id));
  await logAudit(user, { action: "pipeline.update", targetType: "pipeline", targetId: id, targetLabel: name, detail: `Renomeou o funil para "${name}".` });
  revalidatePath(CFG);
  ret(id);
}

export async function archivePipeline(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const p = await ownedPipeline(user, id);
  if (!p) return;
  if (p.isDefault) return ret(id, "err=defaultpipe"); // o padrão nunca é removido
  const archive = !p.archivedAt;
  await db.update(pipelines).set({ archivedAt: archive ? new Date() : null }).where(eq(pipelines.id, id));
  await logAudit(user, { action: "pipeline.archive", targetType: "pipeline", targetId: id, targetLabel: p.name, detail: archive ? `Arquivou o funil "${p.name}".` : `Reativou o funil "${p.name}".` });
  revalidatePath(CFG);
  ret(archive ? undefined : id);
}

// ---- Etapas ----------------------------------------------------------------
export async function createStage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const pipelineId = String(formData.get("pipelineId") ?? "");
  const p = await ownedPipeline(user, pipelineId);
  if (!p) return;
  const label = text(formData, "label", 60);
  if (!label) return ret(pipelineId, "err=stagelabel");
  const color = text(formData, "color", 20);
  const kind = text(formData, "kind", 10);
  const key = await uniqueStageKey(user, pipelineId, label);
  const [maxRow] = await db.select({ m: sql<number>`coalesce(max(${pipelineStages.sortOrder}),0)::int` }).from(pipelineStages).where(eq(pipelineStages.pipelineId, pipelineId));
  await db.insert(pipelineStages).values({
    companyId: user.companyId,
    pipelineId,
    key,
    label,
    color: isPaletteColor(color) ? color : "sky",
    kind: isStageKind(kind) ? kind : "open",
    sortOrder: (maxRow?.m ?? 0) + 1,
  });
  await logAudit(user, { action: "pipeline.stage.create", targetType: "pipeline", targetId: pipelineId, targetLabel: label, detail: `Adicionou a etapa "${label}" ao funil "${p.name}".` });
  revalidatePath(CFG);
  revalidatePath("/funil");
  ret(pipelineId);
}

export async function updateStage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const s = await ownedStage(user, id);
  if (!s) return;
  const label = text(formData, "label", 60) || s.label;
  const color = text(formData, "color", 20);
  const kind = text(formData, "kind", 10);
  await db
    .update(pipelineStages)
    .set({
      label,
      color: isPaletteColor(color) ? color : s.color,
      kind: isStageKind(kind) ? kind : s.kind,
      automationNote: text(formData, "automationNote", 300) || null,
      entryRule: text(formData, "entryRule", 300) || null,
      exitRule: text(formData, "exitRule", 300) || null,
    })
    .where(eq(pipelineStages.id, id));
  await logAudit(user, { action: "pipeline.stage.update", targetType: "pipeline", targetId: s.pipelineId, targetLabel: label, detail: `Editou a etapa "${label}".` });
  revalidatePath(CFG);
  revalidatePath("/funil");
  ret(s.pipelineId);
}

// Reordena uma etapa para cima/baixo trocando a posição com a vizinha ativa.
export async function moveStage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const dir = String(formData.get("dir") ?? "");
  const s = await ownedStage(user, id);
  if (!s) return;
  const active = await listStages(user, s.pipelineId, { activeOnly: true });
  const idx = active.findIndex((x) => x.id === id);
  const swapWith = dir === "up" ? active[idx - 1] : active[idx + 1];
  if (idx < 0 || !swapWith) return ret(s.pipelineId);
  await db.update(pipelineStages).set({ sortOrder: swapWith.sortOrder }).where(eq(pipelineStages.id, s.id));
  await db.update(pipelineStages).set({ sortOrder: s.sortOrder }).where(eq(pipelineStages.id, swapWith.id));
  revalidatePath(CFG);
  revalidatePath("/funil");
  ret(s.pipelineId);
}

// Arquiva (soft-delete) uma etapa e remaneja os contatos dela para outra etapa
// ativa — nunca deixa cartões órfãos (spec 14.4).
export async function archiveStage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const reassignTo = String(formData.get("reassignTo") ?? "");
  const s = await ownedStage(user, id);
  if (!s) return;
  const p = await ownedPipeline(user, s.pipelineId);
  if (!p) return;
  const active = await listStages(user, s.pipelineId, { activeOnly: true });
  if (active.length <= 1) return ret(s.pipelineId, "err=laststage"); // precisa sobrar etapa
  const target = active.find((x) => x.id !== id && x.key === reassignTo);
  if (!target) return ret(s.pipelineId, "err=reassign");

  // Remaneja contatos: os do funil (e, no padrão, também os sem funil definido).
  const pipeCond = p.isDefault
    ? sql`(${patients.pipelineId} = ${p.id} OR ${patients.pipelineId} IS NULL)`
    : eq(patients.pipelineId, p.id);
  await db
    .update(patients)
    .set({ stage: target.key })
    .where(and(eq(patients.companyId, user.companyId), eq(patients.stage, s.key), pipeCond));
  await db.update(pipelineStages).set({ archivedAt: new Date() }).where(eq(pipelineStages.id, id));
  await logAudit(user, { action: "pipeline.stage.archive", targetType: "pipeline", targetId: s.pipelineId, targetLabel: s.label, detail: `Arquivou a etapa "${s.label}" e moveu os contatos para "${target.label}".` });
  revalidatePath(CFG);
  revalidatePath("/funil");
  ret(s.pipelineId);
}

export async function unarchiveStage(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const s = await ownedStage(user, id);
  if (!s) return;
  await db.update(pipelineStages).set({ archivedAt: null }).where(eq(pipelineStages.id, id));
  await logAudit(user, { action: "pipeline.stage.unarchive", targetType: "pipeline", targetId: s.pipelineId, targetLabel: s.label, detail: `Reativou a etapa "${s.label}".` });
  revalidatePath(CFG);
  revalidatePath("/funil");
  ret(s.pipelineId);
}
