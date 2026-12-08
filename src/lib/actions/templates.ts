"use server";

import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { clinicalTemplates, clinicalFavorites, favoriteKindEnum } from "@/db/schema";
import type { TemplateSection, TemplateVital } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import type { CurrentUser } from "@/lib/auth";

export type TemplateState = { error?: string; ok?: boolean } | undefined;

// Configurar modelos é a fatia clínica do no-code (spec 8.8/14): exige a
// permissão de administração. Médicos usam os modelos; a gestão os configura.
async function requireConfig(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  return user;
}

async function loadTemplate(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(clinicalTemplates)
    .where(and(eq(clinicalTemplates.id, id), eq(clinicalTemplates.companyId, user.companyId)))
    .limit(1);
  return rows[0];
}
function revalidateTemplates(id?: string) {
  revalidatePath("/configuracoes/modelos-clinicos");
  if (id) revalidatePath(`/configuracoes/modelos-clinicos/${id}`);
}
// Qualquer mudança estrutural incrementa a versão; notas antigas não mudam.
async function bumpVersion(id: string, patch: Partial<typeof clinicalTemplates.$inferInsert> = {}) {
  await db
    .update(clinicalTemplates)
    .set({ ...patch, version: sql`${clinicalTemplates.version} + 1`, updatedAt: new Date() })
    .where(eq(clinicalTemplates.id, id));
}

const createSchema = z.object({
  name: z.string().trim().min(1, "Dê um nome ao modelo."),
  kind: z.enum(["encounter", "anamnesis", "procedure_note"]),
  specialty: z.string().trim().optional(),
  appointmentType: z.string().trim().optional(),
});
export async function createTemplate(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const parsed = createSchema.safeParse({
    name: formData.get("name"),
    kind: formData.get("kind") || "encounter",
    specialty: formData.get("specialty") || undefined,
    appointmentType: formData.get("appointmentType") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const [created] = await db
    .insert(clinicalTemplates)
    .values({
      companyId: user.companyId,
      name: parsed.data.name,
      kind: parsed.data.kind,
      specialty: parsed.data.specialty || null,
      appointmentType: parsed.data.appointmentType || null,
      createdBy: user.id,
    })
    .returning({ id: clinicalTemplates.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.create", targetType: "template", targetId: created.id, targetLabel: parsed.data.name, detail: `Criou o modelo clínico ${parsed.data.name}` },
  );
  redirect(`/configuracoes/modelos-clinicos/${created.id}`);
}

export async function updateTemplateMeta(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return { error: "Modelo fora do seu acesso." };
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { error: "Dê um nome ao modelo." };
  await bumpVersion(tpl.id, {
    name,
    specialty: String(formData.get("specialty") ?? "").trim() || null,
    appointmentType: String(formData.get("appointmentType") ?? "").trim() || null,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.update", targetType: "template", targetId: tpl.id, targetLabel: name, detail: "Atualizou os dados do modelo (nova versão)" },
  );
  revalidateTemplates(tpl.id);
  return { ok: true };
}

const sectionSchema = z.object({
  id: z.string().uuid(),
  label: z.string().trim().min(1, "Dê um nome à seção."),
  type: z.enum(["text", "textarea", "select"]),
  required: z.string().optional(),
  defaultText: z.string().trim().optional(),
  options: z.string().trim().optional(),
});
export async function addSection(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const parsed = sectionSchema.safeParse({
    id: formData.get("id"),
    label: formData.get("label"),
    type: formData.get("type") || "textarea",
    required: formData.get("required") || undefined,
    defaultText: formData.get("defaultText") || undefined,
    options: formData.get("options") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const tpl = await loadTemplate(user, parsed.data.id);
  if (!tpl) return { error: "Modelo fora do seu acesso." };

  const section: TemplateSection = {
    label: parsed.data.label,
    type: parsed.data.type,
    required: parsed.data.required === "1",
    defaultText: parsed.data.defaultText || undefined,
    options: parsed.data.type === "select" && parsed.data.options
      ? parsed.data.options.split(",").map((s) => s.trim()).filter(Boolean)
      : undefined,
  };
  await bumpVersion(tpl.id, { sections: [...tpl.sections, section] });
  revalidateTemplates(tpl.id);
  return { ok: true };
}

export async function removeSection(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const idx = Number(formData.get("index") ?? -1);
  if (idx < 0 || idx >= tpl.sections.length) return;
  const sections = tpl.sections.filter((_, i) => i !== idx);
  await bumpVersion(tpl.id, { sections });
  revalidateTemplates(tpl.id);
}

const vitalSchema = z.object({
  id: z.string().uuid(),
  label: z.string().trim().min(1, "Dê um nome ao sinal vital."),
  unit: z.string().trim().optional(),
  min: z.string().trim().optional(),
  max: z.string().trim().optional(),
});
export async function addVital(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const parsed = vitalSchema.safeParse({
    id: formData.get("id"),
    label: formData.get("label"),
    unit: formData.get("unit") || undefined,
    min: formData.get("min") || undefined,
    max: formData.get("max") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  const tpl = await loadTemplate(user, parsed.data.id);
  if (!tpl) return { error: "Modelo fora do seu acesso." };

  const toNum = (s?: string) => (s && s !== "" && Number.isFinite(Number(s.replace(",", "."))) ? Number(s.replace(",", ".")) : null);
  const vital: TemplateVital = {
    label: parsed.data.label,
    unit: parsed.data.unit || undefined,
    min: toNum(parsed.data.min),
    max: toNum(parsed.data.max),
  };
  await bumpVersion(tpl.id, { vitals: [...tpl.vitals, vital] });
  revalidateTemplates(tpl.id);
  return { ok: true };
}

export async function removeVital(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const idx = Number(formData.get("index") ?? -1);
  if (idx < 0 || idx >= tpl.vitals.length) return;
  const vitals = tpl.vitals.filter((_, i) => i !== idx);
  await bumpVersion(tpl.id, { vitals });
  revalidateTemplates(tpl.id);
}

export async function duplicateTemplate(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const [copy] = await db
    .insert(clinicalTemplates)
    .values({
      companyId: user.companyId,
      name: `${tpl.name} (cópia)`,
      kind: tpl.kind,
      specialty: tpl.specialty,
      appointmentType: tpl.appointmentType,
      sections: tpl.sections,
      vitals: tpl.vitals,
      active: true,
      isDefault: false,
      createdBy: user.id,
    })
    .returning({ id: clinicalTemplates.id });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.duplicate", targetType: "template", targetId: copy.id, targetLabel: tpl.name, detail: `Duplicou o modelo ${tpl.name}` },
  );
  redirect(`/configuracoes/modelos-clinicos/${copy.id}`);
}

// Aposentar mantém as notas históricas e tira o modelo das novas escolhas.
export async function setTemplateActive(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl) return;
  const active = String(formData.get("active") ?? "") === "1";
  await db
    .update(clinicalTemplates)
    .set({ active, isDefault: active ? tpl.isDefault : false, updatedAt: new Date() })
    .where(eq(clinicalTemplates.id, tpl.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: active ? "template.reactivate" : "template.retire", targetType: "template", targetId: tpl.id, targetLabel: tpl.name, detail: active ? "Reativou um modelo" : "Aposentou um modelo (histórico preservado)" },
  );
  revalidateTemplates(tpl.id);
}

// Define o padrão por tipo (um padrão por combinação kind + tipo de consulta).
export async function setDefaultTemplate(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const tpl = await loadTemplate(user, String(formData.get("id") ?? ""));
  if (!tpl || !tpl.active) return;
  // Limpa o padrão anterior do mesmo tipo e marca este.
  await db
    .update(clinicalTemplates)
    .set({ isDefault: false })
    .where(and(eq(clinicalTemplates.companyId, user.companyId), eq(clinicalTemplates.kind, tpl.kind)));
  await db.update(clinicalTemplates).set({ isDefault: true }).where(eq(clinicalTemplates.id, tpl.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "template.set_default", targetType: "template", targetId: tpl.id, targetLabel: tpl.name, detail: `Definiu ${tpl.name} como modelo padrão (${tpl.kind})` },
  );
  revalidateTemplates(tpl.id);
}

const favSchema = z.object({
  kind: z.enum(favoriteKindEnum.enumValues),
  name: z.string().trim().min(1, "Informe o favorito."),
  detail: z.string().trim().optional(),
});
export async function addFavorite(_prev: TemplateState, formData: FormData): Promise<TemplateState> {
  const user = await requireConfig();
  const parsed = favSchema.safeParse({
    kind: formData.get("kind"),
    name: formData.get("name"),
    detail: formData.get("detail") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  await db.insert(clinicalFavorites).values({
    companyId: user.companyId,
    kind: parsed.data.kind,
    name: parsed.data.name,
    detail: parsed.data.detail || null,
  });
  revalidateTemplates();
  return { ok: true };
}

export async function removeFavorite(formData: FormData): Promise<void> {
  const user = await requireConfig();
  const id = String(formData.get("id") ?? "");
  await db.delete(clinicalFavorites).where(and(eq(clinicalFavorites.id, id), eq(clinicalFavorites.companyId, user.companyId)));
  revalidateTemplates();
}
