"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { dentalEntries, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isValidTooth, conditionLabel, CONDITION_ORDER, type ToothCondition } from "@/lib/dental";

// Autoria do odontograma é do profissional (como o resto do prontuário: só médico/
// dentista escreve). Visualização mais ampla é tratada na página.
export async function addDentalEntry(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const patientId = String(formData.get("patientId") ?? "");
  if (!patientId) return;
  if (user.role !== "doctor") redirect(`/pacientes/${patientId}/prontuario/odontograma?err=perfil`);

  const pat = await db
    .select({ id: patients.id, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pat[0]) return;

  const tooth = String(formData.get("tooth") ?? "").trim();
  const condition = String(formData.get("condition") ?? "") as ToothCondition;
  if (!isValidTooth(tooth)) return redirect(`/pacientes/${patientId}/prontuario/odontograma?err=dente`);
  if (!CONDITION_ORDER.includes(condition)) return redirect(`/pacientes/${patientId}/prontuario/odontograma?err=condicao`);
  const surface = String(formData.get("surface") ?? "").trim().toUpperCase().slice(0, 12) || null;
  const note = String(formData.get("note") ?? "").trim().slice(0, 500) || null;

  await db.insert(dentalEntries).values({
    companyId: user.companyId,
    clinicId: pat[0].clinicId,
    patientId,
    tooth,
    condition,
    surface,
    note,
    performedBy: user.id,
    performedByName: user.name,
  });

  await logAudit(user, {
    action: "dental_entry.create",
    targetType: "patient",
    targetId: patientId,
    detail: `Odontograma: dente ${tooth} marcado como ${conditionLabel[condition]}${surface ? ` (${surface})` : ""}.`,
  });
  revalidatePath(`/pacientes/${patientId}/prontuario/odontograma`);
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  redirect(`/pacientes/${patientId}/prontuario/odontograma?ok=1&tooth=${tooth}`);
}
