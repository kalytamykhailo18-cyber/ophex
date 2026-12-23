"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { appointments, customFields, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isFieldType, slugifyKey, validateValue, isCustomFieldEntity, DEFAULT_ENTITY } from "@/lib/custom-fields";
import { listFieldDefs, getFieldDef } from "@/lib/custom-fields-server";
import { okResult, errResult, type FormResult } from "@/lib/form-result";
import type { CurrentUser } from "@/lib/auth";

const CFG = "/configuracoes/campos";

// Mantém o usuário na aba da entidade escolhida após cada ação.
function cfgFor(entity: string, suffix = ""): string {
  const base = entity && entity !== DEFAULT_ENTITY ? `${CFG}?entity=${encodeURIComponent(entity)}` : CFG;
  if (!suffix) return base;
  return base.includes("?") ? `${base}&${suffix}` : `${base}?${suffix}`;
}
function readEntity(formData: FormData): string {
  const e = String(formData.get("entity") ?? DEFAULT_ENTITY);
  return isCustomFieldEntity(e) ? e : DEFAULT_ENTITY;
}

function parseOptions(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50);
}

async function uniqueKey(user: CurrentUser, entity: string, label: string): Promise<string> {
  const basekey = slugifyKey(label);
  const existing = await listFieldDefs(user, { entity });
  const taken = new Set(existing.map((f) => f.key));
  if (!taken.has(basekey)) return basekey;
  let i = 2;
  while (taken.has(`${basekey}_${i}`)) i++;
  return `${basekey}_${i}`;
}

export async function createField(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const entity = readEntity(formData);
  const label = String(formData.get("label") ?? "").trim().slice(0, 80);
  const type = String(formData.get("type") ?? "text");
  if (!label || !isFieldType(type)) return errResult("Informe um nome e um tipo válido para o campo.");
  const options = type === "select" ? parseOptions(String(formData.get("options") ?? "")) : [];
  if (type === "select" && options.length === 0) return errResult("Um campo do tipo Lista precisa de ao menos uma opção.");

  const key = await uniqueKey(user, entity, label);
  const [maxRow] = await db
    .select({ m: sql<number>`coalesce(max(${customFields.sortOrder}),0)::int` })
    .from(customFields)
    .where(and(eq(customFields.companyId, user.companyId), eq(customFields.entity, entity)));
  await db.insert(customFields).values({
    companyId: user.companyId,
    entity,
    key,
    label,
    type: type as "text" | "number" | "date" | "select" | "currency" | "phone",
    required: String(formData.get("required") ?? "") === "on",
    defaultValue: String(formData.get("defaultValue") ?? "").trim() || null,
    options,
    helpText: String(formData.get("helpText") ?? "").trim().slice(0, 200) || null,
    showOnCard: String(formData.get("showOnCard") ?? "") === "on",
    showOn360: String(formData.get("showOn360") ?? "on") === "on",
    sortOrder: (maxRow?.m ?? 0) + 1,
  });
  await logAudit(user, { action: "custom_field.create", targetType: "custom_field", targetLabel: label, detail: `Criou o campo personalizado "${label}" (${type}) em ${entity}.` });
  revalidatePath(CFG);
  return okResult("Campo adicionado.");
}

export async function updateField(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const f = await getFieldDef(user, id);
  if (!f) return errResult("Campo não encontrado.");
  const label = String(formData.get("label") ?? "").trim().slice(0, 80);
  const type = String(formData.get("type") ?? f.type);
  if (!label || !isFieldType(type)) return errResult("Informe um nome e um tipo válido para o campo.");
  const options = type === "select" ? parseOptions(String(formData.get("options") ?? "")) : [];
  if (type === "select" && options.length === 0) return errResult("Um campo do tipo Lista precisa de ao menos uma opção.");

  await db
    .update(customFields)
    .set({
      label,
      type: type as "text" | "number" | "date" | "select" | "currency" | "phone",
      required: String(formData.get("required") ?? "") === "on",
      defaultValue: String(formData.get("defaultValue") ?? "").trim() || null,
      options,
      helpText: String(formData.get("helpText") ?? "").trim().slice(0, 200) || null,
      showOnCard: String(formData.get("showOnCard") ?? "") === "on",
      showOn360: String(formData.get("showOn360") ?? "") === "on",
      updatedAt: new Date(),
    })
    .where(eq(customFields.id, id));
  await logAudit(user, { action: "custom_field.update", targetType: "custom_field", targetId: id, targetLabel: label, detail: `Editou o campo personalizado "${label}".` });
  revalidatePath(CFG);
  return okResult("Alterações salvas.");
}

export async function archiveField(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const f = await getFieldDef(user, id);
  if (!f) return;
  const archive = !f.archivedAt;
  await db.update(customFields).set({ archivedAt: archive ? new Date() : null, updatedAt: new Date() }).where(eq(customFields.id, id));
  await logAudit(user, { action: "custom_field.archive", targetType: "custom_field", targetId: id, targetLabel: f.label, detail: archive ? `Arquivou o campo "${f.label}" (os valores guardados são preservados).` : `Reativou o campo "${f.label}".` });
  revalidatePath(CFG);
  redirect(cfgFor(f.entity));
}

// Reordena um campo entre os ativos da mesma entidade, trocando o sortOrder com o
// vizinho na direção pedida. Só mexe em campos ativos (arquivados ficam à parte).
export async function moveField(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const dir = String(formData.get("dir") ?? "");
  const f = await getFieldDef(user, id);
  if (!f || (dir !== "up" && dir !== "down")) return;
  const active = (await listFieldDefs(user, { activeOnly: true, entity: f.entity }));
  const idx = active.findIndex((x) => x.id === id);
  if (idx === -1) return redirect(cfgFor(f.entity));
  const swapIdx = dir === "up" ? idx - 1 : idx + 1;
  if (swapIdx < 0 || swapIdx >= active.length) return redirect(cfgFor(f.entity));
  const a = active[idx];
  const b = active[swapIdx];
  // Troca os sortOrder. Se empatarem (seed antigo), desempata pela posição atual.
  const aOrder = a.sortOrder === b.sortOrder ? idx : a.sortOrder;
  const bOrder = a.sortOrder === b.sortOrder ? swapIdx : b.sortOrder;
  await db.update(customFields).set({ sortOrder: bOrder, updatedAt: new Date() }).where(eq(customFields.id, a.id));
  await db.update(customFields).set({ sortOrder: aOrder, updatedAt: new Date() }).where(eq(customFields.id, b.id));
  revalidatePath(CFG);
  redirect(cfgFor(f.entity));
}

// Grava os valores de campos personalizados de um contato (360). Mesma regra de
// edição dos dados cadastrais: médico em leitura; demais com patients.view.
export async function setPatientCustomValues(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const patientId = String(formData.get("patientId") ?? "");
  if (user.role === "doctor") return redirect(`/pacientes/${patientId}`);

  const [owned] = await db.select({ id: patients.id, customValues: patients.customValues }).from(patients).where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId))).limit(1);
  if (!owned) return;

  const defs = await listFieldDefs(user, { activeOnly: true });
  const next: Record<string, string> = { ...(owned.customValues ?? {}) };
  for (const def of defs) {
    const raw = String(formData.get(`cf_${def.key}`) ?? "");
    const res = validateValue(def, raw);
    if (!res.ok) return redirect(`/pacientes/${patientId}?cfErr=${encodeURIComponent(res.error)}`);
    if (res.value === "") delete next[def.key];
    else next[def.key] = res.value;
  }
  await db.update(patients).set({ customValues: next }).where(eq(patients.id, patientId));
  await logAudit(user, { action: "patient.custom_values.update", targetType: "patient", targetId: patientId, detail: "Atualizou os campos personalizados do contato." });
  revalidatePath(`/pacientes/${patientId}`);
  redirect(`/pacientes/${patientId}`);
}

// Grava os campos personalizados de um agendamento (entity='appointment'). Mesma
// permissão das demais edições da agenda (agenda.view).
export async function setAppointmentCustomValues(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "agenda.view");
  const appointmentId = String(formData.get("appointmentId") ?? "");
  const back = `/agenda/${appointmentId}`;

  const [owned] = await db
    .select({ id: appointments.id, customValues: appointments.customValues })
    .from(appointments)
    .where(and(eq(appointments.id, appointmentId), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .limit(1);
  if (!owned) return;

  const defs = await listFieldDefs(user, { activeOnly: true, entity: "appointment" });
  const next: Record<string, string> = { ...(owned.customValues ?? {}) };
  for (const def of defs) {
    const raw = String(formData.get(`cf_${def.key}`) ?? "");
    const res = validateValue(def, raw);
    if (!res.ok) return redirect(`${back}?cfErr=${encodeURIComponent(res.error)}`);
    if (res.value === "") delete next[def.key];
    else next[def.key] = res.value;
  }
  await db.update(appointments).set({ customValues: next }).where(eq(appointments.id, appointmentId));
  await logAudit(user, { action: "appointment.custom_values.update", targetType: "appointment", targetId: appointmentId, detail: "Atualizou os campos personalizados do agendamento." });
  revalidatePath(back);
  redirect(back);
}
