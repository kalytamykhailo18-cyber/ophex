"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { prescriptions, prescriptionItems, prescriptionTemplates, medications, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isControlledName, checkPrescriptionSafety } from "@/lib/meds";
import type { CurrentUser } from "@/lib/auth";

export type RxState = {
  error?: string;
  ok?: boolean;
  requireAck?: boolean;
  conflicts?: string[];
} | undefined;

async function requireDoctor(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") throw new Error("Apenas o profissional de saúde emite receitas.");
  return user;
}

async function ownedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, allergies: patients.allergies, consentStatus: patients.consentStatus })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0];
}

async function loadRx(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(prescriptions)
    .where(and(eq(prescriptions.id, id), tenantFilter(user, prescriptions.companyId, prescriptions.clinicId)))
    .limit(1);
  return rows[0];
}

function revalidateRx(patientId: string, rxId: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  revalidatePath(`/pacientes/${patientId}/prontuario/receita/${rxId}`);
}

async function recomputeControlled(rxId: string) {
  const items = await db.select({ controlled: prescriptionItems.controlled }).from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rxId));
  const controlled = items.some((i) => i.controlled);
  await db.update(prescriptions).set({ controlled, updatedAt: new Date() }).where(eq(prescriptions.id, rxId));
}

function splitList(s: string | null): string[] {
  if (!s) return [];
  return s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
}

// ---- Criar receita (rascunho) e abrir o editor ------------------------------
export async function createPrescription(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const patientId = String(formData.get("patientId") ?? "");
  const encounterId = String(formData.get("encounterId") ?? "") || null;
  const patient = await ownedPatient(user, patientId);
  if (!patient) throw new Error("Paciente fora do seu acesso.");

  const [created] = await db
    .insert(prescriptions)
    .values({ companyId: user.companyId, clinicId: patient.clinicId, patientId: patient.id, doctorId: user.id, encounterId, status: "draft" })
    .returning({ id: prescriptions.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.create", targetType: "patient", targetId: patient.id, targetLabel: patient.name, detail: "Iniciou uma receita (rascunho)" },
  );
  redirect(`/pacientes/${patient.id}/prontuario/receita/${created.id}`);
}

// ---- Itens ------------------------------------------------------------------
const itemSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1, "Informe o medicamento."),
  dose: z.string().optional(),
  route: z.string().optional(),
  frequency: z.string().optional(),
  duration: z.string().optional(),
  quantity: z.string().optional(),
  instructions: z.string().optional(),
});

export async function addRxItem(_prev: RxState, formData: FormData): Promise<RxState> {
  const user = await requireDoctor();
  const parsed = itemSchema.safeParse({
    id: formData.get("id"),
    name: formData.get("name"),
    dose: formData.get("dose") || undefined,
    route: formData.get("route") || undefined,
    frequency: formData.get("frequency") || undefined,
    duration: formData.get("duration") || undefined,
    quantity: formData.get("quantity") || undefined,
    instructions: formData.get("instructions") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const rx = await loadRx(user, parsed.data.id);
  if (!rx) return { error: "Receita fora do seu acesso." };
  if (rx.doctorId !== user.id) return { error: "Somente o autor edita esta receita." };
  if (rx.status !== "draft") return { error: "A receita já foi assinada ou cancelada." };

  const name = parsed.data.name.trim();
  await db.insert(prescriptionItems).values({
    companyId: user.companyId,
    clinicId: rx.clinicId,
    prescriptionId: rx.id,
    name,
    dose: parsed.data.dose?.trim() || null,
    route: parsed.data.route?.trim() || null,
    frequency: parsed.data.frequency?.trim() || null,
    duration: parsed.data.duration?.trim() || null,
    quantity: parsed.data.quantity?.trim() || null,
    instructions: parsed.data.instructions?.trim() || null,
    controlled: isControlledName(name),
  });
  await recomputeControlled(rx.id);
  revalidateRx(rx.patientId, rx.id);
  return { ok: true };
}

export async function removeRxItem(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const itemId = String(formData.get("itemId") ?? "");
  const rows = await db
    .select({ id: prescriptionItems.id, prescriptionId: prescriptionItems.prescriptionId })
    .from(prescriptionItems)
    .where(and(eq(prescriptionItems.id, itemId), tenantFilter(user, prescriptionItems.companyId, prescriptionItems.clinicId)))
    .limit(1);
  const row = rows[0];
  if (!row) return;
  const rx = await loadRx(user, row.prescriptionId);
  if (!rx || rx.doctorId !== user.id || rx.status !== "draft") return;
  await db.delete(prescriptionItems).where(eq(prescriptionItems.id, row.id));
  await recomputeControlled(rx.id);
  revalidateRx(rx.patientId, rx.id);
}

// ---- Assinar: checa alergia/interação; exige aceite com motivo --------------
export async function signPrescription(_prev: RxState, formData: FormData): Promise<RxState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const overrideReason = String(formData.get("overrideReason") ?? "").trim();

  const rx = await loadRx(user, id);
  if (!rx) return { error: "Receita fora do seu acesso." };
  if (rx.doctorId !== user.id) return { error: "Somente o autor assina esta receita." };
  if (!(rx.status === "draft" || rx.status === "signature_failed")) {
    return { error: "A receita não está em estado de assinatura." };
  }

  const items = await db.select({ name: prescriptionItems.name }).from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rx.id));
  if (items.length === 0) return { error: "Adicione ao menos um item antes de assinar." };

  const patient = await ownedPatient(user, rx.patientId);
  const currentMeds = await db
    .select({ name: medications.name })
    .from(medications)
    .where(and(eq(medications.patientId, rx.patientId), eq(medications.status, "current"), tenantFilter(user, medications.companyId, medications.clinicId)));

  const { allergyConflicts, interactionWarnings } = checkPrescriptionSafety(
    items.map((i) => i.name),
    splitList(patient?.allergies ?? null),
    currentMeds.map((m) => m.name),
  );
  const conflicts = [...allergyConflicts, ...interactionWarnings];

  // Alerta interruptivo: exige aceite com motivo (spec 8.3). O override é gravado.
  if (conflicts.length > 0 && !overrideReason) {
    return { requireAck: true, conflicts, error: "Conflito detectado. Confirme com uma justificativa para prosseguir." };
  }

  if (conflicts.length > 0 && overrideReason) {
    await logAudit(
      { id: user.id, name: user.name, companyId: user.companyId },
      { action: "rx.override", targetType: "patient", targetId: rx.patientId, targetLabel: patient?.name ?? "Paciente", detail: `Ignorou alerta ao prescrever: ${overrideReason}` },
    );
  }

  // Envia para assinatura externa (Memed/ICP-Brasil). Fica pendente até o
  // provedor confirmar — nada inválido é enviado ao paciente nesse meio-tempo.
  await db
    .update(prescriptions)
    .set({
      status: "signature_pending",
      signatureProvider: "memed",
      signatureError: null,
      overrideReason: overrideReason || rx.overrideReason || null,
      updatedAt: new Date(),
    })
    .where(eq(prescriptions.id, rx.id));

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.sign_request", targetType: "patient", targetId: rx.patientId, targetLabel: patient?.name ?? "Paciente", detail: "Enviou a receita para assinatura" },
  );

  revalidateRx(rx.patientId, rx.id);
  return { ok: true };
}

// ---- Retorno do provedor de assinatura (simulado) ---------------------------
// Na integração real estes dois estados chegam por webhook do Memed/ICP-Brasil.
export async function confirmSignature(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx || rx.doctorId !== user.id || rx.status !== "signature_pending") return;
  const ref = `MEMED-${rx.id.slice(0, 8).toUpperCase()}`;
  await db
    .update(prescriptions)
    .set({ status: "signed", signatureRef: ref, signedAt: new Date(), signedBy: user.id, updatedAt: new Date() })
    .where(eq(prescriptions.id, rx.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.signed", targetType: "patient", targetId: rx.patientId, targetLabel: ref, detail: "Receita assinada pelo provedor" },
  );
  revalidateRx(rx.patientId, rx.id);
}

export async function failSignature(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx || rx.doctorId !== user.id || rx.status !== "signature_pending") return;
  await db
    .update(prescriptions)
    .set({ status: "signature_failed", signatureError: "Certificado indisponível no provedor. Tente novamente.", updatedAt: new Date() })
    .where(eq(prescriptions.id, rx.id));
  revalidateRx(rx.patientId, rx.id);
}

// ---- Enviar ao paciente (com consentimento) ---------------------------------
export async function sendPrescription(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const channel = String(formData.get("channel") ?? "whatsapp");
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx || rx.doctorId !== user.id) return;
  if (rx.status !== "signed") return;
  const patient = await ownedPatient(user, rx.patientId);
  if (!patient) return;

  // Controlado não vai por envio eletrônico; consentimento é obrigatório.
  if (rx.controlled) {
    await db.update(prescriptions).set({ sentAt: new Date(), sentChannel: channel, sentResult: "bloqueado: receita controlada não é enviada eletronicamente", updatedAt: new Date() }).where(eq(prescriptions.id, rx.id));
    revalidateRx(rx.patientId, rx.id);
    return;
  }
  if (patient.consentStatus !== "granted") {
    await db.update(prescriptions).set({ sentAt: new Date(), sentChannel: channel, sentResult: "bloqueado: sem consentimento do paciente", updatedAt: new Date() }).where(eq(prescriptions.id, rx.id));
    revalidateRx(rx.patientId, rx.id);
    return;
  }

  await db
    .update(prescriptions)
    .set({ sentAt: new Date(), sentChannel: channel, sentResult: "entregue", updatedAt: new Date() })
    .where(eq(prescriptions.id, rx.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.send", targetType: "patient", targetId: rx.patientId, targetLabel: patient.name, detail: `Enviou a receita ao paciente (${channel})` },
  );
  revalidateRx(rx.patientId, rx.id);
}

// ---- Cancelar (mantém o registro) -------------------------------------------
export async function cancelPrescription(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const reason = String(formData.get("reason") ?? "").trim();
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx || rx.doctorId !== user.id || rx.status === "canceled") return;
  if (!reason) return;
  await db
    .update(prescriptions)
    .set({ status: "canceled", canceledAt: new Date(), canceledReason: reason, updatedAt: new Date() })
    .where(eq(prescriptions.id, rx.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.cancel", targetType: "patient", targetId: rx.patientId, targetLabel: reason, detail: "Cancelou uma receita" },
  );
  revalidateRx(rx.patientId, rx.id);
}

// ---- Reemitir/renovar a partir de uma receita -------------------------------
export async function reissuePrescription(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const rx = await loadRx(user, String(formData.get("id") ?? ""));
  if (!rx) throw new Error("Receita fora do seu acesso.");
  const srcItems = await db.select().from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rx.id));

  const [created] = await db
    .insert(prescriptions)
    .values({ companyId: user.companyId, clinicId: rx.clinicId, patientId: rx.patientId, doctorId: user.id, status: "draft", replacesId: rx.id })
    .returning({ id: prescriptions.id });

  if (srcItems.length) {
    await db.insert(prescriptionItems).values(
      srcItems.map((i) => ({
        companyId: user.companyId,
        clinicId: rx.clinicId,
        prescriptionId: created.id,
        name: i.name,
        dose: i.dose,
        route: i.route,
        frequency: i.frequency,
        duration: i.duration,
        quantity: i.quantity,
        instructions: i.instructions,
        controlled: i.controlled,
      })),
    );
    await recomputeControlled(created.id);
  }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.reissue", targetType: "patient", targetId: rx.patientId, targetLabel: "Receita", detail: "Reemitiu uma receita a partir de outra" },
  );
  redirect(`/pacientes/${rx.patientId}/prontuario/receita/${created.id}`);
}

// ---- Modelos de receita -----------------------------------------------------
export async function saveRxTemplate(_prev: RxState, formData: FormData): Promise<RxState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { error: "Dê um nome ao modelo." };
  const rx = await loadRx(user, id);
  if (!rx || rx.doctorId !== user.id) return { error: "Receita fora do seu acesso." };
  const items = await db.select().from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rx.id));
  if (items.length === 0) return { error: "Adicione itens antes de salvar o modelo." };

  await db.insert(prescriptionTemplates).values({
    companyId: user.companyId,
    name,
    items: items.map((i) => ({
      name: i.name,
      dose: i.dose ?? "",
      route: i.route ?? "",
      frequency: i.frequency ?? "",
      duration: i.duration ?? "",
      quantity: i.quantity ?? "",
      instructions: i.instructions ?? "",
    })),
    createdBy: user.id,
  });
  revalidateRx(rx.patientId, rx.id);
  return { ok: true };
}

export async function applyRxTemplate(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const templateId = String(formData.get("templateId") ?? "");
  const rx = await loadRx(user, id);
  if (!rx || rx.doctorId !== user.id || rx.status !== "draft") return;
  const tplRows = await db
    .select()
    .from(prescriptionTemplates)
    .where(and(eq(prescriptionTemplates.id, templateId), eq(prescriptionTemplates.companyId, user.companyId)))
    .limit(1);
  const tpl = tplRows[0];
  if (!tpl) return;
  const items = (tpl.items ?? []) as Record<string, string>[];
  if (items.length) {
    await db.insert(prescriptionItems).values(
      items.map((i) => ({
        companyId: user.companyId,
        clinicId: rx.clinicId,
        prescriptionId: rx.id,
        name: i.name,
        dose: i.dose || null,
        route: i.route || null,
        frequency: i.frequency || null,
        duration: i.duration || null,
        quantity: i.quantity || null,
        instructions: i.instructions || null,
        controlled: isControlledName(i.name),
      })),
    );
    await recomputeControlled(rx.id);
  }
  revalidateRx(rx.patientId, rx.id);
}
