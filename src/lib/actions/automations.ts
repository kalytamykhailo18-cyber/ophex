"use server";

import { z } from "zod";
import { and, eq, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { automations, automationVersions, automationTriggerEnum, subscriptions } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { templateByKey, statusLabel, isStatus } from "@/lib/automations";
import {
  validateAutomation,
  snapshotOf,
  conditionReadout,
  simulateAutomationRun,
  addableByKind,
  type DryRunResult,
} from "@/lib/automation-builder";
import type { CurrentUser } from "@/lib/auth";
import type { AutomationStatus, AutomationStep, AutomationCondition } from "@/db/schema";
import type { PlanId } from "@/lib/billing";

async function companyPlan(companyId: string): Promise<PlanId> {
  const rows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  return (rows[0]?.plan as PlanId) ?? "profissional";
}

function num(v: FormDataEntryValue | null): number | null {
  const n = parseInt(String(v ?? ""), 10);
  return Number.isFinite(n) ? n : null;
}

const CAP = "automations.view" as const;

function audit(user: CurrentUser) {
  return { id: user.id, name: user.name, companyId: user.companyId };
}

async function loadAutomation(user: CurrentUser, id: string) {
  if (!id) return null;
  const [row] = await db
    .select()
    .from(automations)
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)))
    .limit(1);
  return row ?? null;
}

// --- Compat: criação simples antiga (formulário de estado) ------------------
const schema = z.object({
  name: z.string().min(2, "Dê um nome à automação."),
  trigger: z.enum(automationTriggerEnum.enumValues),
  delayHours: z.string().optional(),
  message: z.string().optional(),
});
export type AutomationState = { error?: string; ok?: boolean } | undefined;

export async function createAutomation(_prev: AutomationState, formData: FormData): Promise<AutomationState> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const parsed = schema.safeParse({
    name: formData.get("name"),
    trigger: formData.get("trigger"),
    delayHours: formData.get("delayHours") || undefined,
    message: formData.get("message") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const delay = parsed.data.delayHours ? parseInt(parsed.data.delayHours, 10) : null;
  await db.insert(automations).values({
    companyId: user.companyId,
    name: parsed.data.name.trim(),
    trigger: parsed.data.trigger,
    delayHours: Number.isFinite(delay as number) ? delay : null,
    message: parsed.data.message?.trim() || null,
    status: "active",
    active: true,
    createdBy: user.id,
  });
  revalidatePath("/automacoes");
  return { ok: true };
}

// --- spec 12.1: criar a partir de modelo ------------------------------------
export async function createFromTemplate(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const key = String(formData.get("template") ?? "");
  const tpl = templateByKey[key];
  if (!tpl) return;
  const [created] = await db
    .insert(automations)
    .values({
      companyId: user.companyId,
      name: tpl.name,
      trigger: tpl.trigger,
      description: tpl.description,
      conditions: tpl.conditions,
      actions: tpl.actions,
      exitOn: tpl.exitOn,
      status: "draft",
      active: false,
      createdBy: user.id,
    })
    .returning({ id: automations.id });
  await logAudit(audit(user), { action: "automation.create", targetType: "automation", targetId: created.id, targetLabel: tpl.name, detail: `Criou a automação "${tpl.name}" a partir do modelo (rascunho)` });
  revalidatePath("/automacoes");
  redirect(`/automacoes/${created.id}`);
}

export async function createBlankAutomation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const name = (String(formData.get("name") ?? "").trim()) || "Nova automação";
  const triggerRaw = String(formData.get("trigger") ?? "");
  const trigger = (automationTriggerEnum.enumValues as string[]).includes(triggerRaw) ? (triggerRaw as (typeof automationTriggerEnum.enumValues)[number]) : "lead_reactivation";
  const [created] = await db
    .insert(automations)
    .values({ companyId: user.companyId, name, trigger, status: "draft", active: false, createdBy: user.id })
    .returning({ id: automations.id });
  await logAudit(audit(user), { action: "automation.create", targetType: "automation", targetId: created.id, targetLabel: name, detail: `Criou a automação "${name}" em branco (rascunho)` });
  revalidatePath("/automacoes");
  redirect(`/automacoes/${created.id}`);
}

export async function duplicateAutomation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const src = await loadAutomation(user, id);
  if (!src) return;
  const name = `${src.name} (cópia)`;
  const [created] = await db
    .insert(automations)
    .values({
      companyId: user.companyId,
      name,
      trigger: src.trigger,
      delayHours: src.delayHours,
      message: src.message,
      description: src.description,
      conditions: src.conditions,
      actions: src.actions,
      exitOn: src.exitOn,
      frequencyCapHours: src.frequencyCapHours,
      quietHours: src.quietHours,
      reEnroll: src.reEnroll,
      status: "draft",
      active: false,
      createdBy: user.id,
    })
    .returning({ id: automations.id });
  await logAudit(audit(user), { action: "automation.duplicate", targetType: "automation", targetId: created.id, targetLabel: name, detail: `Duplicou a automação "${src.name}"` });
  revalidatePath("/automacoes");
  redirect(`/automacoes/${created.id}`);
}

// Pausar / ativar. Mantém active em sincronia com status.
export async function setAutomationStatus(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const statusRaw = String(formData.get("status") ?? "");
  if (!isStatus(statusRaw) || statusRaw === "archived") return;
  const status = statusRaw as AutomationStatus;
  const row = await loadAutomation(user, id);
  if (!row) return;
  // Arquivar é terminal (não há caminho de desarquivar; nada zera archivedAt). Sem
  // esta guarda, ativar/pausar uma automação ARQUIVADA pela lista ou por request
  // forjado a traria de volta a "active" com archivedAt ainda setado — e o runtime
  // matricula contatos em TODA automação status="active" (sequences.ts), religando
  // um fluxo que o gestor encerrou. Arquivada só sai do lugar por recriação/duplicação.
  if (row.archivedAt || row.status === "archived") return;
  // Defesa em profundidade: nunca ativar um fluxo incompleto, mesmo que a UI
  // tente — espelha o gate do detalhe (validateAutomation + canActivate) para
  // a lista e qualquer outro caminho não passarem por cima dele.
  if (status === "active") {
    const plan = await companyPlan(user.companyId);
    const issues = validateAutomation({ actions: row.actions, exitOn: row.exitOn, reEnroll: row.reEnroll }, plan);
    if (issues.length > 0) return;
  }
  // Transicao condicionada a uma MUDANCA real de status (ne + RETURNING): o status
  // lido e anterior a escrita. Sem o gate, um re-clique no estado atual (ou um POST
  // repetido/forjado para o mesmo status) gravava um "Mudou para X" falso sem nada
  // mudar. So o vencedor da transicao audita.
  const changed = await db
    .update(automations)
    .set({ status, active: status === "active", updatedAt: new Date() })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId), ne(automations.status, status)))
    .returning({ id: automations.id });
  if (!changed[0]) { revalidatePath("/automacoes"); revalidatePath(`/automacoes/${id}`); return; }
  await logAudit(audit(user), { action: "automation.status", targetType: "automation", targetId: id, targetLabel: row.name, detail: `Mudou "${row.name}" para ${statusLabel[status]}` });
  revalidatePath("/automacoes");
  revalidatePath(`/automacoes/${id}`);
}

export async function archiveAutomation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadAutomation(user, id);
  if (!row) return;
  // Arquivamento condicionado a ainda NAO estar arquivada (ne "archived" + RETURNING):
  // arquivar e terminal, entao um duplo clique (ou arquivar pela lista e pelo detalhe
  // ao mesmo tempo) gravava DUAS trilhas "Arquivou a automação" (a 2a re-reportando o
  // mesmo enrolledCount) sem nada mudar. So o vencedor audita.
  const archived = await db
    .update(automations)
    .set({ status: "archived", active: false, archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId), ne(automations.status, "archived")))
    .returning({ id: automations.id });
  if (!archived[0]) { revalidatePath("/automacoes"); revalidatePath(`/automacoes/${id}`); return; }
  await logAudit(audit(user), { action: "automation.archive", targetType: "automation", targetId: id, targetLabel: row.name, detail: `Arquivou a automação "${row.name}"${row.enrolledCount > 0 ? ` (tinha ${row.enrolledCount} contato(s) em andamento)` : ""}` });
  revalidatePath("/automacoes");
  revalidatePath(`/automacoes/${id}`);
}

export async function renameAutomation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const row = await loadAutomation(user, id);
  if (!row || !name) return;
  await db.update(automations).set({ name, updatedAt: new Date() }).where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
  await logAudit(audit(user), { action: "automation.rename", targetType: "automation", targetId: id, targetLabel: name, detail: `Renomeou "${row.name}" para "${name}"` });
  revalidatePath("/automacoes");
  revalidatePath(`/automacoes/${id}`);
}

// --- spec 12.2: construtor (gatilho, condições, passos, timing, saídas) -----
// Toda edição marca hasUnpublishedChanges; a versão em produção só muda ao ativar.
async function markDirty(id: string, companyId: string, patch: Record<string, unknown>) {
  await db
    .update(automations)
    .set({ ...patch, hasUnpublishedChanges: true, updatedAt: new Date() })
    .where(and(eq(automations.id, id), eq(automations.companyId, companyId)));
  revalidatePath(`/automacoes/${id}`);
}

export async function updateAutomationTrigger(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const t = String(formData.get("trigger") ?? "");
  const row = await loadAutomation(user, id);
  if (!row || !(automationTriggerEnum.enumValues as string[]).includes(t)) return;
  await markDirty(id, user.companyId, { trigger: t });
  await logAudit(audit(user), { action: "automation.edit", targetType: "automation", targetId: id, targetLabel: row.name, detail: "Mudou o gatilho" });
}

export async function addCondition(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const field = String(formData.get("field") ?? "");
  const op = String(formData.get("op") ?? "");
  const value = String(formData.get("value") ?? "").trim();
  const row = await loadAutomation(user, id);
  if (!row || !field || !op || !value) return;
  const next: AutomationCondition[] = [...row.conditions, { field, op, value, readout: conditionReadout(field, op, value) }];
  await markDirty(id, user.companyId, { conditions: next });
  await logAudit(audit(user), { action: "automation.edit", targetType: "automation", targetId: id, targetLabel: row.name, detail: "Adicionou uma condição" });
}

export async function removeCondition(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const idx = num(formData.get("index"));
  const row = await loadAutomation(user, id);
  if (!row || idx == null) return;
  const next = row.conditions.filter((_, i) => i !== idx);
  await markDirty(id, user.companyId, { conditions: next });
}

export async function addStep(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const kind = String(formData.get("kind") ?? "") as AutomationStep["kind"];
  const meta = addableByKind[kind];
  const row = await loadAutomation(user, id);
  if (!row || !meta) return;
  const step: AutomationStep = {
    kind,
    label: meta.label,
    detail: meta.needsDelay ? undefined : meta.defaultDetail,
    delayHours: meta.needsDelay ? 24 : undefined,
    risk: kind === "payment_link" ? "money" : "safe",
    minPlan: meta.minPlan,
  };
  await markDirty(id, user.companyId, { actions: [...row.actions, step] });
  await logAudit(audit(user), { action: "automation.edit", targetType: "automation", targetId: id, targetLabel: row.name, detail: `Adicionou o passo "${meta.label}"` });
}

export async function updateStep(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const idx = num(formData.get("index"));
  const row = await loadAutomation(user, id);
  if (!row || idx == null || idx < 0 || idx >= row.actions.length) return;
  const detail = String(formData.get("detail") ?? "").trim();
  const delayRaw = num(formData.get("delayHours"));
  // Um "esperar" precisa de pelo menos 1 hora. A UI já força min=1, mas um envio
  // adulterado/antigo com 0 ou negativo agendaria o próximo passo no passado
  // (atraso <= 0 vira disparo imediato na sequences.ts), estourando as mensagens
  // ao contato sem o intervalo configurado. Trava o piso no servidor.
  const delay = delayRaw != null ? Math.max(1, delayRaw) : null;
  const actions = row.actions.map((s, i) => {
    if (i !== idx) return s;
    return { ...s, detail: s.kind === "wait" ? s.detail : detail || s.detail, delayHours: s.kind === "wait" ? (delay ?? s.delayHours) : s.delayHours };
  });
  await markDirty(id, user.companyId, { actions });
}

export async function removeStep(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const idx = num(formData.get("index"));
  const row = await loadAutomation(user, id);
  if (!row || idx == null) return;
  await markDirty(id, user.companyId, { actions: row.actions.filter((_, i) => i !== idx) });
}

export async function moveStep(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const idx = num(formData.get("index"));
  const dir = String(formData.get("dir") ?? "");
  const row = await loadAutomation(user, id);
  if (!row || idx == null) return;
  const j = dir === "up" ? idx - 1 : idx + 1;
  if (j < 0 || j >= row.actions.length) return;
  const actions = [...row.actions];
  [actions[idx], actions[j]] = [actions[j], actions[idx]];
  await markDirty(id, user.companyId, { actions });
}

export async function updateTiming(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadAutomation(user, id);
  if (!row) return;
  const cap = num(formData.get("frequencyCapHours"));
  const reEnrollRaw = String(formData.get("reEnroll") ?? "ignore");
  const reEnroll = ["ignore", "restart", "queue"].includes(reEnrollRaw) ? reEnrollRaw : "ignore";
  await markDirty(id, user.companyId, {
    frequencyCapHours: cap,
    quietHours: formData.get("quietHours") === "on",
    reEnroll,
  });
  await logAudit(audit(user), { action: "automation.edit", targetType: "automation", targetId: id, targetLabel: row.name, detail: "Ajustou cadência e reinscrição" });
}

export async function updateExits(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadAutomation(user, id);
  if (!row) return;
  const exits = formData.getAll("exit").map(String).filter(Boolean);
  await markDirty(id, user.companyId, { exitOn: exits });
}

// Ativar: valida, tira um instantâneo (nova versão em produção) e liga o fluxo.
export async function activateAutomation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadAutomation(user, id);
  if (!row) return;
  const plan = await companyPlan(user.companyId);
  const issues = validateAutomation({ actions: row.actions, exitOn: row.exitOn, reEnroll: row.reEnroll }, plan);
  if (issues.length > 0) return; // UI desativa o botão; guarda extra no servidor.

  // Serializa ativações concorrentes da MESMA automação (advisory lock): version=
  // row.version+1 era read-then-insert sem trava e o índice (automation_id, version)
  // NÃO é único — dois cliques gravavam versões duplicadas; e o insert da versão + o
  // update ficavam fora de transação (versão órfã numa falha). Mesmo padrão de
  // publishAgent/publishFlow (INC453/454). Relê version sob a trava.
  const version = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`automation-version:${id}`}, 0))`);
    const [cur] = await tx.select({ version: automations.version }).from(automations).where(and(eq(automations.id, id), eq(automations.companyId, user.companyId))).limit(1);
    const v = (cur?.version ?? row.version) + 1;
    await tx.insert(automationVersions).values({
      companyId: user.companyId,
      automationId: id,
      version: v,
      snapshot: snapshotOf(row),
      note: `Ativada v${v}`,
      publishedBy: user.id,
      publishedByName: user.name,
    });
    await tx
      .update(automations)
      .set({ status: "active", active: true, version: v, publishedVersion: v, hasUnpublishedChanges: false, updatedAt: new Date() })
      .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
    return v;
  });
  await logAudit(audit(user), { action: "automation.activate", targetType: "automation", targetId: id, targetLabel: row.name, detail: `Ativou "${row.name}" (v${version})` });
  revalidatePath("/automacoes");
  revalidatePath(`/automacoes/${id}`);
}

export async function rollbackAutomation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const toVersion = num(formData.get("version"));
  const row = await loadAutomation(user, id);
  if (!row || toVersion == null) return;
  const [snap] = await db
    .select()
    .from(automationVersions)
    .where(and(eq(automationVersions.automationId, id), eq(automationVersions.version, toVersion)))
    .limit(1);
  if (!snap) return;
  const s = snap.snapshot;
  // Reverter publica e ATIVA esta versão, então ela precisa passar na mesma
  // validação que activateAutomation exige (sem passo, sem saída num fluxo que
  // fala com o paciente, laço de reinscrição, passo acima do plano). Sem esta
  // guarda, reverter para uma versão antiga -- publicada antes destas travas
  // existirem, ou sob um plano que depois caiu -- reativava um fluxo que o
  // produto se recusa a ativar (ex.: mensagens ao paciente sem fim). A página
  // já esconde o botão nesses casos; esta é a guarda de servidor.
  const plan = await companyPlan(user.companyId);
  const issues = validateAutomation({ actions: s.actions, exitOn: s.exitOn, reEnroll: s.reEnroll }, plan);
  if (issues.length > 0) return;

  // Mesma serialização do activateAutomation: advisory lock por automação, relê
  // version sob a trava, insere a versão + atualiza a automação juntos.
  const version = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`automation-version:${id}`}, 0))`);
    const [cur] = await tx.select({ version: automations.version }).from(automations).where(and(eq(automations.id, id), eq(automations.companyId, user.companyId))).limit(1);
    const v = (cur?.version ?? row.version) + 1;
    await tx.insert(automationVersions).values({
      companyId: user.companyId,
      automationId: id,
      version: v,
      snapshot: s,
      note: `Rollback para a v${toVersion}`,
      publishedBy: user.id,
      publishedByName: user.name,
    });
    await tx
      .update(automations)
      .set({
        trigger: s.trigger as (typeof automationTriggerEnum.enumValues)[number],
        description: s.description,
        conditions: s.conditions,
        actions: s.actions,
        exitOn: s.exitOn,
        frequencyCapHours: s.frequencyCapHours,
        quietHours: s.quietHours,
        reEnroll: s.reEnroll,
        version: v,
        publishedVersion: v,
        status: "active",
        active: true,
        hasUnpublishedChanges: false,
        updatedAt: new Date(),
      })
      .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
    return v;
  });
  await logAudit(audit(user), { action: "automation.rollback", targetType: "automation", targetId: id, targetLabel: row.name, detail: `Reverteu "${row.name}" para a v${toVersion} (nova v${version})` });
  revalidatePath(`/automacoes/${id}`);
}

// Teste em dry-run: devolve o que CADA passo faria num cenário, sem executar.
export async function dryRunAutomation(id: string, scenario: string): Promise<DryRunResult | null> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const row = await loadAutomation(user, id);
  if (!row) return null;
  const plan = await companyPlan(user.companyId);
  return simulateAutomationRun({ actions: row.actions, exitOn: row.exitOn, quietHours: row.quietHours }, scenario, plan);
}

// Compat: toggle antigo (alterna ativa/pausada).
export async function toggleAutomation(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadAutomation(user, id);
  if (!row) return;
  // Mesmas guardas de servidor que setAutomationStatus aplica — este toggle antigo
  // não pode ser uma porta dos fundos que as contorne. (1) Arquivar é terminal: um
  // toggle numa automação ARQUIVADA caía em "active" (row.status != "active") e a
  // religava com archivedAt setado — o runtime matricula contatos em TODA automação
  // status="active" (sequences.ts), ressuscitando um fluxo que o gestor encerrou.
  // (2) Nunca ativar um fluxo incompleto/acima do plano (validateAutomation), como
  // activateAutomation e setAutomationStatus exigem.
  if (row.archivedAt || row.status === "archived") return;
  const next: AutomationStatus = row.status === "active" ? "paused" : "active";
  if (next === "active") {
    const plan = await companyPlan(user.companyId);
    const issues = validateAutomation({ actions: row.actions, exitOn: row.exitOn, reEnroll: row.reEnroll }, plan);
    if (issues.length > 0) return;
  }
  await db
    .update(automations)
    .set({ status: next, active: next === "active", updatedAt: new Date() })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
  revalidatePath("/automacoes");
}
