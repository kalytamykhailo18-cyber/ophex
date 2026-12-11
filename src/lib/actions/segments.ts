"use server";

// Fase 5 §5.1 — Ações do público (segmento). Criar, editar, excluir e
// pré-visualizar a contagem ao vivo. Gestão de marketing (automations.view).
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { segments } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { sanitizeDef, isEmptyDef, type SegmentDef } from "@/lib/segments";
import { evaluateSegment } from "@/lib/segments-server";

const CAP = "automations.view" as const;

function defFromForm(fd: FormData): SegmentDef {
  const multi = (k: string) => fd.getAll(k).map(String).filter(Boolean);
  const raw: Record<string, unknown> = {
    stages: multi("stage"),
    tagIds: multi("tag"),
    sources: multi("source"),
    consent: multi("consent"),
    payerType: multi("payer"),
  };
  const rc = String(fd.get("requireChannel") ?? "");
  if (rc) raw.requireChannel = rc;
  const lvOp = String(fd.get("lastVisitOp") ?? "");
  const lvDays = Number(fd.get("lastVisitDays") ?? 0);
  if ((lvOp === "within" || lvOp === "notwithin") && lvDays > 0) raw.lastVisit = { op: lvOp, days: lvDays };
  const cfKey = String(fd.get("customFieldKey") ?? "").trim();
  if (cfKey) raw.customField = { key: cfKey, op: String(fd.get("customFieldOp") ?? "is"), value: String(fd.get("customFieldValue") ?? "") };
  return sanitizeDef(raw);
}

export type PreviewState = { count: number; empty: boolean; error?: string };

// Pré-visualização (useActionState): conta ao vivo quantos contatos casam com os
// critérios atuais, sem salvar nada. Um público sem critérios é recusado.
export async function previewSegmentAction(_prev: PreviewState, formData: FormData): Promise<PreviewState> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const def = defFromForm(formData);
  if (isEmptyDef(def)) return { count: 0, empty: true, error: "Escolha ao menos um critério para o público." };
  const { count } = await evaluateSegment({ companyId: user.companyId, clinicId: user.clinicId }, def, { limit: 100000 });
  return { count, empty: false };
}

export async function saveSegment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "").trim();
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return;
  const description = String(formData.get("description") ?? "").trim() || null;
  const def = defFromForm(formData);
  if (isEmptyDef(def)) return; // não salva um público vazio
  if (id) {
    await db
      .update(segments)
      .set({ name, description, definition: def as Record<string, unknown>, updatedAt: new Date() })
      .where(and(eq(segments.id, id), eq(segments.companyId, user.companyId)));
  } else {
    await db.insert(segments).values({
      companyId: user.companyId,
      clinicId: user.clinicId ?? null,
      name,
      description,
      definition: def as Record<string, unknown>,
      createdBy: user.id,
    });
  }
  revalidatePath("/campanhas");
}

export async function deleteSegment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;
  await db.delete(segments).where(and(eq(segments.id, id), eq(segments.companyId, user.companyId)));
  revalidatePath("/campanhas");
}
