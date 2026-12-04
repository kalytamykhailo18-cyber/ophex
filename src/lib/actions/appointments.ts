"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { appointments, patients } from "@/db/schema";
import { apptStatusEnum } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";

const createSchema = z.object({
  patientId: z.string().uuid("Selecione um paciente."),
  startsAt: z.string().min(1, "Informe data e hora."),
  reason: z.string().optional(),
});

export type ApptState = { error?: string; ok?: boolean } | undefined;

export async function createAppointment(
  _prev: ApptState,
  formData: FormData,
): Promise<ApptState> {
  const user = await requireUser();
  const parsed = createSchema.safeParse({
    patientId: formData.get("patientId"),
    startsAt: formData.get("startsAt"),
    reason: formData.get("reason") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  }

  const start = new Date(parsed.data.startsAt);
  if (Number.isNaN(start.getTime())) return { error: "Data e hora inválidas." };

  // O paciente precisa estar no escopo do usuário; a clínica da consulta herda a do paciente.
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

  await db.insert(appointments).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    doctorId: user.role === "doctor" ? user.id : null,
    startsAt: start,
    endsAt: new Date(start.getTime() + 30 * 60 * 1000),
    reason: parsed.data.reason?.trim() || null,
  });

  revalidatePath("/agenda");
  revalidatePath("/dashboard");
  return { ok: true };
}

const statusSchema = z.enum(apptStatusEnum.enumValues);

export async function setAppointmentStatus(formData: FormData): Promise<void> {
  const user = await requireUser();
  const id = String(formData.get("id") ?? "");
  const status = statusSchema.safeParse(formData.get("status"));
  if (!id || !status.success) return;

  // Só atualiza se a consulta estiver no escopo do inquilino.
  await db
    .update(appointments)
    .set({ status: status.data })
    .where(
      and(
        eq(appointments.id, id),
        tenantFilter(user, appointments.companyId, appointments.clinicId),
      ),
    );

  revalidatePath("/agenda");
  revalidatePath("/dashboard");
}
