"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { customFields, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isFieldType, slugifyKey, validateValue } from "@/lib/custom-fields";
import { listFieldDefs, getFieldDef } from "@/lib/custom-fields-server";
import type { CurrentUser } from "@/lib/auth";

const CFG = "/configuracoes/campos";

function parseOptions(raw: string): string[] {
  return raw
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 50);
}

async function uniqueKey(user: CurrentUser, label: string): Promise<string> {
  const basekey = slugifyKey(label);
  const existing = await listFieldDefs(user, {});
  const taken = new Set(existing.map((f) => f.key));
  if (!taken.has(basekey)) return basekey;
  let i = 2;
  while (taken.has(`${basekey}_${i}`)) i++;
  return `${basekey}_${i}`;
}

export async function createField(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const label = String(formData.get("label") ?? "").trim().slice(0, 80);
  const type = String(formData.get("type") ?? "text");
  if (!label || !isFieldType(type)) return redirect(`${CFG}?err=field`);
  const options = type === "select" ? parseOptions(String(formData.get("options") ?? "")) : [];
  if (type === "select" && options.length === 0) return redirect(`${CFG}?err=options`);

  const key = await uniqueKey(user, label);
  const [maxRow] = await db.select({ m: sql<number>`coalesce(max(${customFields.sortOrder}),0)::int` }).from(customFields).where(eq(customFields.companyId, user.companyId));
  await db.insert(customFields).values({
    companyId: user.companyId,
    entity: "contact",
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
  await logAudit(user, { action: "custom_field.create", targetType: "custom_field", targetLabel: label, detail: `Criou o campo personalizado "${label}" (${type}).` });
  revalidatePath(CFG);
  redirect(CFG);
}

export async function updateField(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  const id = String(formData.get("id") ?? "");
  const f = await getFieldDef(user, id);
  if (!f) return;
  const label = String(formData.get("label") ?? "").trim().slice(0, 80);
  const type = String(formData.get("type") ?? f.type);
  if (!label || !isFieldType(type)) return redirect(`${CFG}?err=field`);
  const options = type === "select" ? parseOptions(String(formData.get("options") ?? "")) : [];
  if (type === "select" && options.length === 0) return redirect(`${CFG}?err=options`);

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
  redirect(CFG);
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
  redirect(CFG);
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
