"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { insurers, insurancePlans, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";

const CFG = "/configuracoes/convenios";
const MANAGEMENT = new Set(["owner", "admin", "manager"]);

async function gate() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  return user;
}

export async function createInsurer(formData: FormData): Promise<void> {
  const user = await gate();
  const name = String(formData.get("name") ?? "").trim();
  const ansCode = String(formData.get("ansCode") ?? "").trim() || null;
  if (!name) return redirect(`${CFG}?err=nome`);
  try {
    await db.insert(insurers).values({ companyId: user.companyId, name, ansCode });
  } catch {
    return redirect(`${CFG}?err=duplicado`);
  }
  await logAudit(user, { action: "insurer.create", targetType: "insurer", targetLabel: name, detail: `Cadastrou a operadora ${name}${ansCode ? ` (ANS ${ansCode})` : ""}.` });
  revalidatePath(CFG);
  redirect(`${CFG}?ok=operadora`);
}

export async function setInsurerActive(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  const active = String(formData.get("active") ?? "") === "true";
  if (!id) return;
  await db.update(insurers).set({ active }).where(and(eq(insurers.id, id), eq(insurers.companyId, user.companyId)));
  await logAudit(user, { action: "insurer.toggle", targetType: "insurer", targetId: id, detail: active ? "Reativou a operadora." : "Arquivou a operadora." });
  revalidatePath(CFG);
  redirect(CFG);
}

export async function createPlan(formData: FormData): Promise<void> {
  const user = await gate();
  const insurerId = String(formData.get("insurerId") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  const code = String(formData.get("code") ?? "").trim() || null;
  if (!insurerId || !name) return redirect(`${CFG}?err=plano`);
  // operadora precisa ser da empresa
  const owns = await db.select({ id: insurers.id }).from(insurers).where(and(eq(insurers.id, insurerId), eq(insurers.companyId, user.companyId))).limit(1);
  if (!owns[0]) return redirect(`${CFG}?err=plano`);
  await db.insert(insurancePlans).values({ companyId: user.companyId, insurerId, name, code });
  await logAudit(user, { action: "insurance_plan.create", targetType: "insurance_plan", targetLabel: name, detail: `Cadastrou o plano ${name}.` });
  revalidatePath(CFG);
  redirect(`${CFG}?ok=plano`);
}

export async function setPlanActive(formData: FormData): Promise<void> {
  const user = await gate();
  const id = String(formData.get("id") ?? "");
  const active = String(formData.get("active") ?? "") === "true";
  if (!id) return;
  await db.update(insurancePlans).set({ active }).where(and(eq(insurancePlans.id, id), eq(insurancePlans.companyId, user.companyId)));
  revalidatePath(CFG);
  redirect(CFG);
}

// Dados do convênio do paciente (frente de caixa): editável por quem vê o contato.
export async function setPatientInsurance(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const patientId = String(formData.get("patientId") ?? "");
  if (!patientId) return;
  const payerType = String(formData.get("payerType") ?? "private") === "insurance" ? "insurance" : "private";

  // valida escopo do paciente
  const pat = await db
    .select({ id: patients.id })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  if (!pat[0]) return;

  if (payerType === "private") {
    await db
      .update(patients)
      .set({ payerType: "private", insurerId: null, insurancePlanId: null, insuranceCardNumber: null, insuranceCardValidThru: null, insuranceHolderName: null })
      .where(eq(patients.id, patientId));
  } else {
    const insurerId = String(formData.get("insurerId") ?? "") || null;
    const insurancePlanId = String(formData.get("insurancePlanId") ?? "") || null;
    // valida que operadora/plano são da empresa. Um plano escolhido define a
    // operadora (deriva insurerId do plano), então não há como ficar inconsistente.
    let validInsurer: string | null = null;
    let validPlan: string | null = null;
    let insurerName: string | null = null;
    if (insurancePlanId) {
      const r = await db
        .select({ id: insurancePlans.id, insurerId: insurancePlans.insurerId, insurerName: insurers.name })
        .from(insurancePlans)
        .innerJoin(insurers, eq(insurancePlans.insurerId, insurers.id))
        .where(and(eq(insurancePlans.id, insurancePlanId), eq(insurancePlans.companyId, user.companyId)))
        .limit(1);
      if (r[0]) { validPlan = r[0].id; validInsurer = r[0].insurerId; insurerName = r[0].insurerName; }
    }
    if (!validInsurer && insurerId) {
      const r = await db.select({ id: insurers.id, name: insurers.name }).from(insurers).where(and(eq(insurers.id, insurerId), eq(insurers.companyId, user.companyId))).limit(1);
      if (r[0]) { validInsurer = r[0].id; insurerName = r[0].name; }
    }
    await db
      .update(patients)
      .set({
        payerType: "insurance",
        insurerId: validInsurer,
        insurancePlanId: validPlan,
        insuranceName: insurerName,
        insuranceCardNumber: String(formData.get("cardNumber") ?? "").trim() || null,
        insuranceCardValidThru: String(formData.get("cardValidThru") ?? "").trim() || null,
        insuranceHolderName: String(formData.get("holderName") ?? "").trim() || null,
      })
      .where(eq(patients.id, patientId));
  }
  await logAudit(user, { action: "patient.insurance_update", targetType: "patient", targetId: patientId, detail: `Atualizou os dados de convênio do paciente (${payerType}).` });
  revalidatePath(`/pacientes/${patientId}`);
  redirect(`/pacientes/${patientId}`);
}
