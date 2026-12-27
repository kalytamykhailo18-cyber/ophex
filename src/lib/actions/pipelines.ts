"use server";

import { and, asc, eq, inArray, isNull, isNotNull, sql } from "drizzle-orm";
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
  // Um funil novo nasce com uma etapa de entrada, para não ficar vazio. O funil e
  // essa etapa inicial têm de ser gravados juntos (tudo-ou-nada, como addService):
  // fora de uma transação, se o insert da etapa falhar após o do funil já comitado,
  // fica um funil SEM nenhuma etapa — o board abre vazio e o invariante "nunca vazio"
  // é quebrado. Na transação, a falha da etapa desfaz a criação do funil.
  const created = await db.transaction(async (tx) => {
    const [pipe] = await tx.insert(pipelines).values({ companyId: user.companyId, name, sortOrder: (maxRow?.m ?? 0) + 1 }).returning({ id: pipelines.id });
    await tx.insert(pipelineStages).values({ companyId: user.companyId, pipelineId: pipe.id, key: "entrada", label: "Entrada", color: "sky", kind: "open", sortOrder: 1 });
    return pipe;
  });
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
  // Flip arquivar/reativar condicionado ao estado OBSERVADO (isNull/isNotNull +
  // RETURNING): o archivedAt lido é anterior à escrita. Sem o gate, um duplo clique em
  // "Arquivar"/"Reativar" (ou dois cliques concorrentes) gravava DUAS trilhas
  // "Arquivou o funil"/"Reativou o funil" com só uma transição real — mesmo padrão do
  // archiveField (custom-fields) e do togglePublicPage (clinic-profile). Só o vencedor audita.
  const archive = !p.archivedAt;
  const flipped = await db
    .update(pipelines)
    .set({ archivedAt: archive ? new Date() : null })
    .where(and(eq(pipelines.id, id), archive ? isNull(pipelines.archivedAt) : isNotNull(pipelines.archivedAt)))
    .returning({ id: pipelines.id });
  if (flipped[0]) {
    await logAudit(user, { action: "pipeline.archive", targetType: "pipeline", targetId: id, targetLabel: p.name, detail: archive ? `Arquivou o funil "${p.name}".` : `Reativou o funil "${p.name}".` });
  }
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
  // Troca as posições das duas etapas numa transação, travando AMBAS as linhas e
  // relendo o sortOrder atual sob a trava (mesmo rigor do archiveStage). Antes eram
  // dois UPDATEs soltos sobre valores lidos fora de transação: (1) uma falha no 2o
  // deixava as duas etapas com o MESMO sortOrder (ordem do board indefinida); (2)
  // duas reordenações simultâneas liam os mesmos sortOrders e se sobrescreviam,
  // corrompendo a ordem. A trava serializa e a releitura troca sobre os valores
  // atuais. O inArray num único SELECT ... FOR UPDATE trava as linhas em ordem
  // física estável, então duas transações sobre o mesmo par não cruzam (sem deadlock).
  await db.transaction(async (tx) => {
    const locked = await tx
      .select({ id: pipelineStages.id, sortOrder: pipelineStages.sortOrder })
      .from(pipelineStages)
      .where(and(eq(pipelineStages.companyId, user.companyId), inArray(pipelineStages.id, [s.id, swapWith.id])))
      .for("update");
    const a = locked.find((x) => x.id === s.id);
    const b = locked.find((x) => x.id === swapWith.id);
    if (!a || !b) return; // uma das etapas sumiu entre a leitura e a trava
    await tx.update(pipelineStages).set({ sortOrder: b.sortOrder }).where(eq(pipelineStages.id, a.id));
    await tx.update(pipelineStages).set({ sortOrder: a.sortOrder }).where(eq(pipelineStages.id, b.id));
  });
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

  // Remaneja contatos: os do funil (e, no padrão, também os sem funil definido).
  const pipeCond = p.isDefault
    ? sql`(${patients.pipelineId} = ${p.id} OR ${patients.pipelineId} IS NULL)`
    : eq(patients.pipelineId, p.id);

  // Serializa com o lock das etapas do funil + revê o estado SOB a trava, numa única
  // transação. Sem isto havia dois furos no invariante "nunca deixa cartões órfãos"
  // (14.4): (1) a contagem de ativas e a escolha do destino vinham de uma leitura fora
  // da transação — dois arquivamentos concorrentes de etapas DIFERENTES de um funil
  // com 2 ativas liam ambos "ainda há 2", cada um elegia a outra como destino e
  // arquivava as duas, deixando o funil sem etapa ativa e os cartões presos numa etapa
  // arquivada; (2) remanejar contatos e arquivar a etapa eram dois statements soltos —
  // uma falha entre eles movia os contatos de uma etapa que continuava ativa. Agora a
  // releitura trava as linhas, a validação usa o estado atual e as duas escritas
  // comitam juntas (tudo ou nada).
  const outcome = await db.transaction(async (tx) => {
    const stages = await tx
      .select({ id: pipelineStages.id, key: pipelineStages.key, label: pipelineStages.label, archivedAt: pipelineStages.archivedAt })
      .from(pipelineStages)
      .where(and(eq(pipelineStages.companyId, user.companyId), eq(pipelineStages.pipelineId, s.pipelineId)))
      .orderBy(asc(pipelineStages.sortOrder))
      .for("update");
    const active = stages.filter((x) => !x.archivedAt);
    const self = active.find((x) => x.id === id);
    if (!self) return { done: false as const }; // já arquivada em paralelo: nada a fazer
    if (active.length <= 1) return { err: "laststage" as const }; // precisa sobrar etapa
    const target = active.find((x) => x.id !== id && x.key === reassignTo);
    if (!target) return { err: "reassign" as const };
    await tx
      .update(patients)
      .set({ stage: target.key })
      .where(and(eq(patients.companyId, user.companyId), eq(patients.stage, self.key), pipeCond));
    await tx.update(pipelineStages).set({ archivedAt: new Date() }).where(eq(pipelineStages.id, id));
    return { done: true as const, targetLabel: target.label };
  });
  if ("err" in outcome) return ret(s.pipelineId, `err=${outcome.err}`);
  if (outcome.done) {
    await logAudit(user, { action: "pipeline.stage.archive", targetType: "pipeline", targetId: s.pipelineId, targetLabel: s.label, detail: `Arquivou a etapa "${s.label}" e moveu os contatos para "${outcome.targetLabel}".` });
  }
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
  // Reativação condicionada ao estado OBSERVADO (isNotNull + RETURNING): o
  // archivedAt lido é anterior à escrita. Sem o gate, um duplo clique em "Reativar"
  // (ou dois cliques concorrentes) gravava DUAS trilhas "Reativou a etapa" com só
  // uma transição real — mesmo padrão do flip no nível do funil (archivePipeline) e
  // do irmão archiveStage. Só o vencedor audita.
  const reactivated = await db
    .update(pipelineStages)
    .set({ archivedAt: null })
    .where(and(eq(pipelineStages.id, id), isNotNull(pipelineStages.archivedAt)))
    .returning({ id: pipelineStages.id });
  if (reactivated[0]) {
    await logAudit(user, { action: "pipeline.stage.unarchive", targetType: "pipeline", targetId: s.pipelineId, targetLabel: s.label, detail: `Reativou a etapa "${s.label}".` });
  }
  revalidatePath(CFG);
  revalidatePath("/funil");
  ret(s.pipelineId);
}
