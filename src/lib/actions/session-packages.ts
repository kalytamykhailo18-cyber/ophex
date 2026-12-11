"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { sessionPackages, sessionPackageUses, patients, services } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

// Pacotes de sessões são operados pela frente de caixa e pela equipe clínica
// (patients.view: secretária e médico). A gestão tem o mesmo acesso.
async function gate(patientId: string) {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const pat = await db
    .select({ id: patients.id, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return { user, patient: pat[0] };
}
const back = (id: string) => redirect(`/pacientes/${id}/pacotes`);

export async function createSessionPackage(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  if (!patientId) return;
  const { user, patient } = await gate(patientId);
  if (!patient) return;

  const serviceIdRaw = String(formData.get("serviceId") ?? "").trim();
  let serviceId: string | null = null;
  let serviceName: string | null = null;
  if (serviceIdRaw) {
    const sv = await db.select({ id: services.id, name: services.name }).from(services).where(and(eq(services.id, serviceIdRaw), eq(services.companyId, user.companyId))).limit(1);
    if (sv[0]) { serviceId = sv[0].id; serviceName = sv[0].name; }
  }
  const name = (String(formData.get("name") ?? "").trim() || serviceName || "");
  const total = Math.floor(Number(formData.get("totalSessions") ?? 0) || 0);
  if (!name) return redirect(`/pacientes/${patientId}/pacotes?err=nome`);
  if (total < 1) return redirect(`/pacientes/${patientId}/pacotes?err=total`);
  const priceRaw = String(formData.get("price") ?? "").trim();
  const priceCents = priceRaw ? Math.max(0, Math.round(Number(priceRaw) * 100) || 0) : null;
  const note = String(formData.get("note") ?? "").trim().slice(0, 500) || null;

  const ins = await db.insert(sessionPackages).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId,
    serviceId,
    name,
    totalSessions: total,
    priceCents,
    note,
    createdBy: user.id,
    createdByName: user.name,
  }).returning({ id: sessionPackages.id });

  await logAudit(user, { action: "session_package.create", targetType: "patient", targetId: patientId, detail: `Criou o pacote "${name}" (${total} sessões).` });
  revalidatePath(`/pacientes/${patientId}/pacotes`);
  redirect(`/pacientes/${patientId}/pacotes?ok=criado&pkg=${ins[0].id}`);
}

export async function consumeSession(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const packageId = String(formData.get("packageId") ?? "");
  if (!patientId || !packageId) return;
  const { user, patient } = await gate(patientId);
  if (!patient) return;

  const pkgRows = await db
    .select({ id: sessionPackages.id, total: sessionPackages.totalSessions, used: sessionPackages.usedSessions, status: sessionPackages.status, name: sessionPackages.name })
    .from(sessionPackages)
    .where(and(eq(sessionPackages.id, packageId), eq(sessionPackages.patientId, patientId), eq(sessionPackages.companyId, user.companyId)))
    .limit(1);
  const pkg = pkgRows[0];
  if (!pkg) return;
  if (pkg.status !== "active" || pkg.used >= pkg.total) return redirect(`/pacientes/${patientId}/pacotes?err=esgotado`);

  const note = String(formData.get("note") ?? "").trim().slice(0, 300) || null;
  await db.insert(sessionPackageUses).values({
    companyId: user.companyId,
    packageId,
    note,
    performedBy: user.id,
    performedByName: user.name,
  });
  const newUsed = pkg.used + 1;
  await db.update(sessionPackages).set({
    usedSessions: newUsed,
    status: newUsed >= pkg.total ? "completed" : "active",
  }).where(and(eq(sessionPackages.id, packageId), eq(sessionPackages.companyId, user.companyId)));

  await logAudit(user, { action: "session_package.use", targetType: "patient", targetId: patientId, detail: `Registrou 1 sessão do pacote "${pkg.name}" (${newUsed}/${pkg.total}).` });
  revalidatePath(`/pacientes/${patientId}/pacotes`);
  redirect(`/pacientes/${patientId}/pacotes?ok=sessao`);
}

export async function cancelSessionPackage(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  const packageId = String(formData.get("packageId") ?? "");
  if (!patientId || !packageId) return;
  const { user, patient } = await gate(patientId);
  if (!patient) return;
  await db.update(sessionPackages).set({ status: "cancelled" }).where(and(eq(sessionPackages.id, packageId), eq(sessionPackages.patientId, patientId), eq(sessionPackages.companyId, user.companyId)));
  await logAudit(user, { action: "session_package.cancel", targetType: "patient", targetId: patientId, detail: "Cancelou um pacote de sessões." });
  revalidatePath(`/pacientes/${patientId}/pacotes`);
  back(patientId);
}
