"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, waConversations, retentionPolicies, tissGuides } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { logContactEvent } from "@/lib/contact-events";
import { canManageLgpd, retentionType, effectiveMonths, ANONYMIZE_CONFIRM_WORD, ANONYMIZED_NAME } from "@/lib/lgpd";

// Guarda comum: direitos do titular e retenção são de dono/admin. Negar é
// auditado como tentativa sem permissão (spec 14.14: tudo auditado).
async function requireLgpd(action: string, label: string) {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!canManageLgpd(user.role)) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "access.denied", targetType: "capability", targetLabel: label, detail: `Tentou ${action} sem permissão.` },
    );
    throw new Error("Acesso negado.");
  }
  return user;
}

// --- Retenção por tipo de dado ----------------------------------------------

export async function saveRetentionPolicy(formData: FormData): Promise<void> {
  const user = await requireLgpd("alterar a retenção", "lgpd.retention");
  const dataType = String(formData.get("dataType") ?? "");
  const t = retentionType(dataType);
  if (!t) redirect("/configuracoes/lgpd?err=tipo");

  const raw = Number(formData.get("months"));
  const months = effectiveMonths(t, Number.isFinite(raw) ? raw : t.defaultMonths);

  await db
    .insert(retentionPolicies)
    .values({ companyId: user.companyId, dataType: t.key, months })
    .onConflictDoUpdate({ target: [retentionPolicies.companyId, retentionPolicies.dataType], set: { months, updatedAt: new Date() } });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "lgpd.retention", targetType: "retention", targetLabel: t.label, detail: `Definiu a retenção de "${t.label}" para ${months} mês(es).` },
  );

  revalidatePath("/configuracoes/lgpd");
  redirect("/configuracoes/lgpd?saved=retencao");
}

// --- Consentimento (do titular) ---------------------------------------------

export async function setConsentFromLgpd(formData: FormData): Promise<void> {
  const user = await requireLgpd("alterar o consentimento", "lgpd.consent");
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "");
  if (!id || (status !== "granted" && status !== "withdrawn")) redirect("/configuracoes/lgpd");
  // Finalidade (LGPD §5.1): registrada ao conceder; ao retirar, limpa.
  const purpose = String(formData.get("purpose") ?? "").trim().slice(0, 200) || null;

  const owned = await db
    .select({ name: patients.name, companyId: patients.companyId, clinicId: patients.clinicId })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) redirect("/configuracoes/lgpd");

  const now = new Date();
  await db
    .update(patients)
    .set({
      consentStatus: status as "granted" | "withdrawn",
      consentPurpose: status === "granted" ? purpose : null,
      consentAt: now,
    })
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)));

  const purposeNote = status === "granted" && purpose ? ` Finalidade: ${purpose}.` : "";
  await logContactEvent({
    companyId: p.companyId,
    clinicId: p.clinicId,
    patientId: id,
    actor: { id: user.id, name: user.name },
    kind: "lifecycle",
    detail: (status === "granted" ? "Consentimento LGPD registrado." : "Consentimento LGPD retirado.") + purposeNote,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "lgpd.consent", targetType: "patient", targetId: id, targetLabel: p.name, detail: (status === "granted" ? `Registrou o consentimento de ${p.name}.` : `Retirou o consentimento de ${p.name}.`) + purposeNote },
  );

  revalidatePath(`/pacientes/${id}`);
  revalidatePath("/configuracoes/lgpd");
  redirect(`/configuracoes/lgpd?p=${id}&saved=consent`);
}

// --- Anonimização (exclusão com retenção) -----------------------------------

// Anonimiza um titular: remove os dados pessoais mas preserva o que a lei
// manda guardar (prontuário e financeiro). Exige a palavra de confirmação, é
// irreversível e auditada. Também retira o consentimento (interrompe o envio).
export async function anonymizePatient(formData: FormData): Promise<void> {
  const user = await requireLgpd("anonimizar um contato", "lgpd.anonymize");
  const id = String(formData.get("id") ?? "");
  const confirm = String(formData.get("confirm") ?? "").trim().toUpperCase();
  if (!id) redirect("/configuracoes/lgpd");
  if (confirm !== ANONYMIZE_CONFIRM_WORD) redirect(`/configuracoes/lgpd?p=${id}&err=confirm`);

  const owned = await db
    .select({ name: patients.name, companyId: patients.companyId, clinicId: patients.clinicId, lgpdStatus: patients.lgpdStatus })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const p = owned[0];
  if (!p) redirect("/configuracoes/lgpd");
  if (p.lgpdStatus === "anonymized") redirect(`/configuracoes/lgpd?p=${id}&err=jaanon`);

  await db.transaction(async (tx) => {
    await tx
      .update(patients)
      .set({
        name: ANONYMIZED_NAME,
        phone: null,
        email: null,
        document: null,
        birthDate: null,
        notes: null,
        allergies: null,
        riskFlags: null,
        responsibleName: null,
        responsiblePhone: null,
        insuranceName: null,
        source: null,
        customValues: {},
        consentStatus: "withdrawn",
        lgpdStatus: "anonymized",
        anonymizedAt: new Date(),
      })
      .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)));

    // Identificadores pessoais também saem das conversas do inbox.
    await tx
      .update(waConversations)
      .set({ contactName: ANONYMIZED_NAME, phone: "" })
      .where(and(eq(waConversations.patientId, id), eq(waConversations.companyId, p.companyId)));

    // As guias TISS são retidas por obrigação fiscal, mas o nome e a carteirinha
    // do beneficiário (dados pessoais) saem do snapshot. Valor/numero permanecem.
    await tx
      .update(tissGuides)
      .set({ beneficiaryName: ANONYMIZED_NAME, beneficiaryCard: null })
      .where(and(eq(tissGuides.patientId, id), eq(tissGuides.companyId, p.companyId)));
  });

  await logContactEvent({
    companyId: p.companyId,
    clinicId: p.clinicId,
    patientId: id,
    actor: { id: user.id, name: user.name },
    kind: "lifecycle",
    detail: "Titular anonimizado (LGPD): dados pessoais removidos, retenção legal preservada.",
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "lgpd.anonymize", targetType: "patient", targetId: id, targetLabel: p.name, detail: `Anonimizou o titular ${p.name} a pedido (dados pessoais removidos, retenção clínica/financeira mantida).` },
  );

  revalidatePath(`/pacientes/${id}`);
  revalidatePath("/pacientes");
  revalidatePath("/configuracoes/lgpd");
  redirect(`/configuracoes/lgpd?p=${id}&saved=anon`);
}
