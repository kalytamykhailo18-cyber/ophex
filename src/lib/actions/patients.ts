"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { patients, clinics, patientStageEnum } from "@/db/schema";
import { requireUser, assertClinicInScope, tenantFilter } from "@/lib/guard";

const schema = z.object({
  name: z.string().min(2, "Nome muito curto."),
  phone: z.string().optional(),
  clinicId: z.string().uuid().optional(),
  notes: z.string().optional(),
});

export type PatientState = { error?: string; ok?: boolean } | undefined;

export async function createPatient(
  _prev: PatientState,
  formData: FormData,
): Promise<PatientState> {
  const user = await requireUser();
  const parsed = schema.safeParse({
    name: formData.get("name"),
    phone: formData.get("phone") || undefined,
    clinicId: formData.get("clinicId") || undefined,
    notes: formData.get("notes") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  // Clínica alvo: a do usuário, se preso a uma; senão a escolhida no formulário.
  const clinicId = user.clinicId ?? parsed.data.clinicId;
  if (!clinicId) return { error: "Selecione uma clínica." };
  if (!assertClinicInScope(user, clinicId)) return { error: "Clínica fora do seu acesso." };

  // Confirma que a clínica pertence à empresa do usuário.
  const owned = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, clinicId), eq(clinics.companyId, user.companyId)))
    .limit(1);
  if (!owned[0]) return { error: "Clínica inválida." };

  await db.insert(patients).values({
    companyId: user.companyId,
    clinicId,
    name: parsed.data.name.trim(),
    phone: parsed.data.phone?.trim() || null,
    notes: parsed.data.notes?.trim() || null,
  });

  revalidatePath("/pacientes");
  return { ok: true };
}

const stageSchema = z.enum(patientStageEnum.enumValues);

export async function setPatientStage(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  const stage = stageSchema.safeParse(formData.get("stage"));
  if (!id || !stage.success) return;

  await db
    .update(patients)
    .set({ stage: stage.data })
    .where(
      and(
        eq(patients.id, id),
        tenantFilter(user, patients.companyId, patients.clinicId),
      ),
    );

  revalidatePath("/funil");
  revalidatePath(`/pacientes/${id}`);
}
