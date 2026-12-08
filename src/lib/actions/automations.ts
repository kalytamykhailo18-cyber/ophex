"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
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
  await db
    .update(automations)
    .set({ status, active: status === "active", updatedAt: new Date() })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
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
  await db
    .update(automations)
    .set({ status: "archived", active: false, archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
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
  const delay = num(formData.get("delayHours"));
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

  const version = row.version + 1;
  await db.insert(automationVersions).values({
    companyId: user.companyId,
    automationId: id,
    version,
    snapshot: snapshotOf(row),
    note: `Ativada v${version}`,
    publishedBy: user.id,
    publishedByName: user.name,
  });
  await db
    .update(automations)
    .set({ status: "active", active: true, version, publishedVersion: version, hasUnpublishedChanges: false, updatedAt: new Date() })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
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
  const version = row.version + 1;
  await db.insert(automationVersions).values({
    companyId: user.companyId,
    automationId: id,
    version,
    snapshot: s,
    note: `Rollback para a v${toVersion}`,
    publishedBy: user.id,
    publishedByName: user.name,
  });
  await db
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
      version,
      publishedVersion: version,
      status: "active",
      active: true,
      hasUnpublishedChanges: false,
      updatedAt: new Date(),
    })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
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
  const next: AutomationStatus = row.status === "active" ? "paused" : "active";
  await db
    .update(automations)
    .set({ status: next, active: next === "active", updatedAt: new Date() })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
  revalidatePath("/automacoes");
}
