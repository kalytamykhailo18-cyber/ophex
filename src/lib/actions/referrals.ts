"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { referrals, patients, users } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isClinicalRole } from "@/lib/referrals";
import type { CurrentUser } from "@/lib/auth";

export type ReferralState = { error?: string; ok?: boolean; info?: string } | undefined;

// Encaminhar é dos papéis clínicos (spec 8.10). O balcão não enxerga nem cria
// conteúdo clínico de encaminhamento.
async function requireClinical(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (!isClinicalRole(user.role)) throw new Error("Encaminhamento é exclusivo dos papéis clínicos.");
  return user;
}

async function ownedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, consentStatus: patients.consentStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0];
}

async function loadReferral(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(referrals)
    .where(and(eq(referrals.id, id), tenantFilter(user, referrals.companyId, referrals.clinicId)))
    .limit(1);
  return rows[0];
}

function revalidateReferral(patientId: string, id: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  revalidatePath(`/pacientes/${patientId}/prontuario/encaminhamento/${id}`);
  revalidatePath("/alertas");
  revalidatePath("/dashboard");
}

// ---- Criar o encaminhamento e abrir o detalhe -------------------------------
export async function createReferral(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const patientId = String(formData.get("patientId") ?? "");
  const encounterId = String(formData.get("encounterId") ?? "") || null;
  const type = String(formData.get("type") ?? "") === "external" ? "external" : "internal";
  const reason = String(formData.get("reason") ?? "").trim();
  const specialty = String(formData.get("specialty") ?? "").trim() || null;
  const sharedContext = String(formData.get("sharedContext") ?? "").trim() || null;
  const scope = String(formData.get("scope") ?? "").trim() || null;

  const patient = await ownedPatient(user, patientId);
  if (!patient) throw new Error("Paciente fora do seu acesso.");
  if (!reason) throw new Error("Descreva o motivo do encaminhamento.");

  let toDoctorId: string | null = null;
  let toExternalName: string | null = null;

  if (type === "internal") {
    toDoctorId = String(formData.get("toDoctorId") ?? "") || null;
    if (!toDoctorId) throw new Error("Escolha o profissional de destino.");
    if (toDoctorId === user.id) throw new Error("Não é possível encaminhar para si mesmo.");
    // O alvo tem de ser um profissional clínico ativo da mesma empresa.
    const target = await db
      .select({ id: users.id, role: users.role })
      .from(users)
      .where(and(eq(users.id, toDoctorId), eq(users.companyId, user.companyId), eq(users.active, true)))
      .limit(1);
    if (!target[0] || !isClinicalRole(target[0].role)) throw new Error("Destino inválido para encaminhamento interno.");
  } else {
    toExternalName = String(formData.get("toExternalName") ?? "").trim() || null;
    if (!toExternalName) throw new Error("Informe o profissional ou serviço de destino.");
  }

  const [created] = await db
    .insert(referrals)
    .values({
      companyId: user.companyId,
      clinicId: patient.clinicId,
      patientId: patient.id,
      encounterId,
      type,
      fromDoctorId: user.id,
      toDoctorId,
      toExternalName,
      specialty,
      reason,
      sharedContext,
      scope,
      status: "sent",
    })
    .returning({ id: referrals.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "referral.create",
      targetType: "patient",
      targetId: patient.id,
      targetLabel: type === "internal" ? "interno" : (toExternalName ?? "externo"),
      detail:
        type === "internal"
          ? `Encaminhamento interno criado${specialty ? ` (${specialty})` : ""}`
          : `Encaminhamento externo criado para ${toExternalName}${specialty ? ` (${specialty})` : ""}`,
    },
  );

  // Encaminhamento interno concede ao alvo acesso escopado e auditado ao registro
  // deste paciente para este encaminhamento (não abre o prontuário a todos).
  if (type === "internal" && toDoctorId) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      {
        action: "referral.grant_access",
        targetType: "patient",
        targetId: patient.id,
        targetLabel: created.id.slice(0, 8),
        detail: `Concedeu acesso escopado ao profissional de destino${scope ? `: ${scope}` : " para este encaminhamento"}`,
      },
    );
  }

  revalidateReferral(patient.id, created.id);
  redirect(`/pacientes/${patient.id}/prontuario/encaminhamento/${created.id}`);
}

// ---- Externo: confirmar consentimento e liberar para imprimir/enviar --------
// Como a receita (spec 8.3), o documento externo exige consentimento do paciente.
export async function sendExternalReferral(_prev: ReferralState, formData: FormData): Promise<ReferralState> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref) return { error: "Encaminhamento fora do seu acesso." };
  if (ref.type !== "external") return { error: "Apenas encaminhamentos externos são enviados ao paciente." };

  const patient = await ownedPatient(user, ref.patientId);
  if (!patient) return { error: "Paciente fora do seu acesso." };
  if (patient.consentStatus !== "granted") {
    return { error: "O paciente não autorizou o compartilhamento. Registre o consentimento antes de enviar o documento." };
  }

  await db.update(referrals).set({ consentConfirmed: true, updatedAt: new Date() }).where(eq(referrals.id, ref.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "referral.external.send", targetType: "patient", targetId: ref.patientId, targetLabel: ref.toExternalName ?? "externo", detail: "Liberou o documento de encaminhamento externo (consentimento confirmado)" },
  );
  revalidateReferral(ref.patientId, ref.id);
  return { ok: true, info: "Documento liberado para impressão/envio." };
}

// ---- Alvo interno aceita ----------------------------------------------------
export async function acceptReferral(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref || ref.type !== "internal") return;
  if (ref.toDoctorId !== user.id) throw new Error("Apenas o profissional de destino aceita o encaminhamento.");
  if (ref.status !== "sent") return;
  await db.update(referrals).set({ status: "accepted", respondedAt: new Date(), respondedBy: user.id, updatedAt: new Date() }).where(eq(referrals.id, ref.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "referral.accept", targetType: "patient", targetId: ref.patientId, targetLabel: ref.id.slice(0, 8), detail: "Aceitou o encaminhamento interno" },
  );
  revalidateReferral(ref.patientId, ref.id);
}

// ---- Concluir ---------------------------------------------------------------
// Interno: o profissional de destino conclui após atender. Externo: quem
// encaminhou marca como concluído ao confirmar o retorno/realização.
export async function completeReferral(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref) return;
  if (ref.type === "internal") {
    if (ref.toDoctorId !== user.id) throw new Error("Apenas o profissional de destino conclui o encaminhamento interno.");
    if (ref.status !== "accepted") return;
  } else {
    if (ref.fromDoctorId !== user.id) throw new Error("Apenas quem encaminhou conclui o encaminhamento externo.");
    if (ref.status !== "sent") return;
  }
  await db.update(referrals).set({ status: "completed", completedAt: new Date(), updatedAt: new Date() }).where(eq(referrals.id, ref.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "referral.complete", targetType: "patient", targetId: ref.patientId, targetLabel: ref.id.slice(0, 8), detail: "Concluiu o encaminhamento" },
  );
  revalidateReferral(ref.patientId, ref.id);
}

// ---- Recusar / devolver (notifica quem encaminhou via alertas) --------------
export async function declineReferral(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const ref = await loadReferral(user, String(formData.get("referralId") ?? ""));
  if (!ref || ref.type !== "internal") return;
  if (ref.toDoctorId !== user.id) throw new Error("Apenas o profissional de destino recusa o encaminhamento.");
  if (ref.status !== "sent" && ref.status !== "accepted") return;
  const returning = String(formData.get("mode") ?? "") === "return";
  const declineReason = String(formData.get("declineReason") ?? "").trim() || null;
  await db
    .update(referrals)
    .set({ status: returning ? "returned" : "declined", declineReason, respondedAt: new Date(), respondedBy: user.id, updatedAt: new Date() })
    .where(eq(referrals.id, ref.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: returning ? "referral.return" : "referral.decline",
      targetType: "patient",
      targetId: ref.patientId,
      targetLabel: ref.id.slice(0, 8),
      detail: `${returning ? "Devolveu" : "Recusou"} o encaminhamento${declineReason ? `: ${declineReason}` : ""}`,
    },
  );
  revalidateReferral(ref.patientId, ref.id);
}
