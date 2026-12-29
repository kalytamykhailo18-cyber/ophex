"use server";

// Fase 5 §5.1 — Ações do público (segmento). Criar, editar, excluir e
// pré-visualizar a contagem ao vivo. Gestão de marketing (automations.view).
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { segments } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { sanitizeDef, isEmptyDef, SEGMENT_MAX, type SegmentDef } from "@/lib/segments";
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
  const bday = String(fd.get("birthday") ?? "");
  if (bday) raw.birthday = bday;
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
  const { count } = await evaluateSegment({ companyId: user.companyId, clinicId: user.clinicId }, def, { limit: SEGMENT_MAX });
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
  // Um público define quem recebe um disparo de marketing (dado sensível/LGPD):
  // registrar quem criou/alterou/excluiu a audiência é uma ação administrativa
  // auditável, como nos demais cadastros (campos, etiquetas, roteamento). Auditado
  // só no efeito real (RETURNING), sem evento falso quando o escopo não casa.
  if (id) {
    const updated = await db
      .update(segments)
      .set({ name, description, definition: def as Record<string, unknown>, updatedAt: new Date() })
      .where(and(eq(segments.id, id), eq(segments.companyId, user.companyId)))
      .returning({ id: segments.id });
    if (updated[0]) {
      await logAudit(user, { action: "segment.update", targetType: "segment", targetId: updated[0].id, targetLabel: name, detail: `Editou o público "${name}".` });
    }
  } else {
    const [created] = await db
      .insert(segments)
      .values({
        companyId: user.companyId,
        clinicId: user.clinicId ?? null,
        name,
        description,
        definition: def as Record<string, unknown>,
        createdBy: user.id,
      })
      .returning({ id: segments.id });
    if (created) {
      await logAudit(user, { action: "segment.create", targetType: "segment", targetId: created.id, targetLabel: name, detail: `Criou o público "${name}".` });
    }
  }
  revalidatePath("/campanhas");
}

export async function deleteSegment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;
  const deleted = await db
    .delete(segments)
    .where(and(eq(segments.id, id), eq(segments.companyId, user.companyId)))
    .returning({ id: segments.id, name: segments.name });
  if (deleted[0]) {
    // Campanhas já disparadas guardam seu próprio segmentSnapshot, então excluir o
    // público não afeta o histórico nem os envios em curso (segmentId é set null).
    await logAudit(user, { action: "segment.delete", targetType: "segment", targetId: deleted[0].id, targetLabel: deleted[0].name, detail: `Excluiu o público "${deleted[0].name}".` });
  }
  revalidatePath("/campanhas");
}
