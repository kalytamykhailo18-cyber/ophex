"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { tags, patientTags, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logContactEvent } from "@/lib/contact-events";
import { logAudit } from "@/lib/audit";

export type TagState = { error?: string; ok?: boolean } | undefined;

const HEX = /^#[0-9a-fA-F]{6}$/;

// Garante que um contato está no escopo do usuário; devolve-o ou null.
async function loadPatient(user: Awaited<ReturnType<typeof requireUser>>, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

const applySchema = z.object({
  patientId: z.string().uuid(),
  // Aplica uma etiqueta existente (tagId) ou cria uma nova pelo nome.
  tagId: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(40).optional(),
  color: z.string().optional(),
});

// Aplica uma etiqueta a um contato. Cria a etiqueta na empresa se vier por nome
// e ainda não existir (catálogo reutilizável). Idempotente por contato+etiqueta.
export async function applyTag(_prev: TagState, formData: FormData): Promise<TagState> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  const parsed = applySchema.safeParse({
    patientId: formData.get("patientId"),
    tagId: formData.get("tagId") || undefined,
    name: formData.get("name")?.toString().trim() || undefined,
    color: formData.get("color")?.toString() || undefined,
  });
  if (!parsed.success) return { error: "Dados inválidos." };
  const p = await loadPatient(user, parsed.data.patientId);
  if (!p) return { error: "Contato fora do seu acesso." };

  let tagId = parsed.data.tagId;
  let tagName = "";
  if (!tagId) {
    const name = parsed.data.name;
    if (!name) return { error: "Informe uma etiqueta." };
    const color = parsed.data.color && HEX.test(parsed.data.color) ? parsed.data.color : "#64748b";
    // Reusa a etiqueta existente (mesmo nome) ou cria.
    const existing = await db.select({ id: tags.id, name: tags.name }).from(tags).where(and(eq(tags.companyId, user.companyId), eq(tags.name, name))).limit(1);
    if (existing[0]) {
      tagId = existing[0].id;
      tagName = existing[0].name;
    } else {
      const [created] = await db.insert(tags).values({ companyId: user.companyId, name, color }).returning({ id: tags.id, name: tags.name });
      tagId = created.id;
      tagName = created.name;
    }
  } else {
    const t = await db.select({ id: tags.id, name: tags.name }).from(tags).where(and(eq(tags.id, tagId), eq(tags.companyId, user.companyId))).limit(1);
    if (!t[0]) return { error: "Etiqueta inválida." };
    tagName = t[0].name;
  }

  // Idempotente: se já aplicada, nada a fazer.
  const dup = await db.select({ id: patientTags.id }).from(patientTags).where(and(eq(patientTags.patientId, p.id), eq(patientTags.tagId, tagId), eq(patientTags.companyId, user.companyId))).limit(1);
  if (!dup[0]) {
    await db.insert(patientTags).values({ companyId: user.companyId, patientId: p.id, tagId });
    await logContactEvent({ companyId: user.companyId, clinicId: p.clinicId, patientId: p.id, actor: { id: user.id, name: user.name }, kind: "note", detail: `Etiqueta aplicada: ${tagName}.` });
    await logAudit(user, { action: "contact.tag.add", targetType: "patient", targetId: p.id, detail: `Aplicou a etiqueta "${tagName}" ao contato ${p.name}.` });
  }
  revalidatePath(`/pacientes/${p.id}`);
  revalidatePath("/funil");
  return { ok: true };
}

const removeSchema = z.object({ patientId: z.string().uuid(), tagId: z.string().uuid() });

// Remove uma etiqueta de um contato.
export async function removeTag(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "crm.view");
  const parsed = removeSchema.safeParse({ patientId: formData.get("patientId"), tagId: formData.get("tagId") });
  if (!parsed.success) return;
  const p = await loadPatient(user, parsed.data.patientId);
  if (!p) return;
  await db.delete(patientTags).where(and(eq(patientTags.patientId, p.id), eq(patientTags.tagId, parsed.data.tagId), eq(patientTags.companyId, user.companyId)));
  await logAudit(user, { action: "contact.tag.remove", targetType: "patient", targetId: p.id, detail: `Removeu uma etiqueta do contato ${p.name}.` });
  revalidatePath(`/pacientes/${p.id}`);
  revalidatePath("/funil");
}
