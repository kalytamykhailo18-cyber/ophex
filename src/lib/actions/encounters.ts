"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { encounters, patients } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";

const schema = z.object({
  patientId: z.string().uuid(),
  complaint: z.string().optional(),
  notes: z.string().min(1, "Escreva a evolução do atendimento."),
  diagnosis: z.string().optional(),
});

export type EncounterState = { error?: string; ok?: boolean } | undefined;

export async function createEncounter(
  _prev: EncounterState,
  formData: FormData,
): Promise<EncounterState> {
  const user = await requireUser();
  const parsed = schema.safeParse({
    patientId: formData.get("patientId"),
    complaint: formData.get("complaint") || undefined,
    notes: formData.get("notes"),
    diagnosis: formData.get("diagnosis") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId })
    .from(patients)
    .where(
      and(
        eq(patients.id, parsed.data.patientId),
        tenantFilter(user, patients.companyId, patients.clinicId),
      ),
    )
    .limit(1);
  const patient = rows[0];
  if (!patient) return { error: "Paciente fora do seu acesso." };

  await db.insert(encounters).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    doctorId: user.role === "doctor" ? user.id : null,
    complaint: parsed.data.complaint?.trim() || null,
    notes: parsed.data.notes.trim(),
    diagnosis: parsed.data.diagnosis?.trim() || null,
  });

  revalidatePath(`/pacientes/${patient.id}`);
  return { ok: true };
}
