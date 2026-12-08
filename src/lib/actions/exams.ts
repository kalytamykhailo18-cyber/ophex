"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { examRequests, examItems, examResults, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { findExamPanel, nextExamStatus } from "@/lib/exams";
import type { CurrentUser } from "@/lib/auth";

export type ExamState = { error?: string; ok?: boolean } | undefined;

// Pedir e revisar é do médico (spec 8.4). Operar o fluxo (coletar, anexar
// resultado, enviar o pedido) pode ser do balcão quando tem acesso — aqui o
// acesso é ter patients.view.
async function requireDoctor(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") throw new Error("Apenas o profissional de saúde pede e revisa exames.");
  return user;
}
async function requireOperator(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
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
async function loadExam(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(examRequests)
    .where(and(eq(examRequests.id, id), tenantFilter(user, examRequests.companyId, examRequests.clinicId)))
    .limit(1);
  return rows[0];
}
function revalidateExam(patientId: string, examId: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  revalidatePath(`/pacientes/${patientId}/prontuario/exame/${examId}`);
}

// ---- Criar pedido (rascunho = solicitado) e abrir o editor ------------------
export async function createExamRequest(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const patientId = String(formData.get("patientId") ?? "");
  const encounterId = String(formData.get("encounterId") ?? "") || null;
  const patient = await ownedPatient(user, patientId);
  if (!patient) throw new Error("Paciente fora do seu acesso.");

  const [created] = await db
    .insert(examRequests)
    .values({ companyId: user.companyId, clinicId: patient.clinicId, patientId: patient.id, doctorId: user.id, encounterId, status: "requested" })
    .returning({ id: examRequests.id });

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "exam.create", targetType: "patient", targetId: patient.id, targetLabel: patient.name, detail: "Abriu um pedido de exame" },
  );
  redirect(`/pacientes/${patient.id}/prontuario/exame/${created.id}`);
}

// ---- Itens e painéis --------------------------------------------------------
export async function addExamItem(_prev: ExamState, formData: FormData): Promise<ExamState> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const name = String(formData.get("name") ?? "").trim();
  if (!name) return { error: "Informe o exame." };
  const exam = await loadExam(user, id);
  if (!exam) return { error: "Pedido fora do seu acesso." };
  if (exam.doctorId !== user.id) return { error: "Somente o autor edita o pedido." };
  if (exam.status !== "requested") return { error: "O pedido já saiu da edição." };
  await db.insert(examItems).values({ companyId: user.companyId, clinicId: exam.clinicId, requestId: exam.id, name });
  await db.update(examRequests).set({ updatedAt: new Date() }).where(eq(examRequests.id, exam.id));
  revalidateExam(exam.patientId, exam.id);
  return { ok: true };
}

export async function removeExamItem(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const itemId = String(formData.get("itemId") ?? "");
  const rows = await db
    .select({ id: examItems.id, requestId: examItems.requestId })
    .from(examItems)
    .where(and(eq(examItems.id, itemId), tenantFilter(user, examItems.companyId, examItems.clinicId)))
    .limit(1);
  const row = rows[0];
  if (!row) return;
  const exam = await loadExam(user, row.requestId);
  if (!exam || exam.doctorId !== user.id || exam.status !== "requested") return;
  await db.delete(examItems).where(eq(examItems.id, row.id));
  revalidateExam(exam.patientId, exam.id);
}

export async function applyExamPanel(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const id = String(formData.get("id") ?? "");
  const panelName = String(formData.get("panel") ?? "");
  const exam = await loadExam(user, id);
  if (!exam || exam.doctorId !== user.id || exam.status !== "requested") return;
  const panel = findExamPanel(panelName);
  if (!panel) return;
  await db.insert(examItems).values(panel.items.map((name) => ({ companyId: user.companyId, clinicId: exam.clinicId, requestId: exam.id, name })));
  revalidateExam(exam.patientId, exam.id);
}

const metaSchema = z.object({
  id: z.string().uuid(),
  indication: z.string().optional(),
  priority: z.enum(["routine", "priority", "urgent"]),
});
export async function updateExamRequest(_prev: ExamState, formData: FormData): Promise<ExamState> {
  const user = await requireDoctor();
  const parsed = metaSchema.safeParse({ id: formData.get("id"), indication: formData.get("indication") || undefined, priority: formData.get("priority") });
  if (!parsed.success) return { error: "Dados inválidos." };
  const exam = await loadExam(user, parsed.data.id);
  if (!exam || exam.doctorId !== user.id) return { error: "Pedido fora do seu acesso." };
  await db
    .update(examRequests)
    .set({ indication: parsed.data.indication?.trim() || null, priority: parsed.data.priority, updatedAt: new Date() })
    .where(eq(examRequests.id, exam.id));
  revalidateExam(exam.patientId, exam.id);
  return { ok: true };
}

// ---- Fluxo (coletado, aguardando resultado) — operador ----------------------
export async function advanceExamStatus(formData: FormData): Promise<void> {
  const user = await requireOperator();
  const exam = await loadExam(user, String(formData.get("id") ?? ""));
  if (!exam) return;
  const next = nextExamStatus(exam.status);
  if (!next) return;
  await db.update(examRequests).set({ status: next as typeof exam.status, updatedAt: new Date() }).where(eq(examRequests.id, exam.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "exam.advance", targetType: "patient", targetId: exam.patientId, targetLabel: next, detail: `Avançou o pedido de exame para ${next}` },
  );
  revalidateExam(exam.patientId, exam.id);
}

// ---- Anexar resultado (operador; confirma identidade do paciente) -----------
const uploadSchema = z.object({
  id: z.string().uuid(),
  fileName: z.string().min(1, "Informe o arquivo do resultado."),
  value: z.string().optional(),
  confirmIdentity: z.string().optional(),
});
export async function uploadExamResult(_prev: ExamState, formData: FormData): Promise<ExamState> {
  const user = await requireOperator();
  const parsed = uploadSchema.safeParse({
    id: formData.get("id"),
    fileName: formData.get("fileName"),
    value: formData.get("value") || undefined,
    confirmIdentity: formData.get("confirmIdentity") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };
  if (parsed.data.confirmIdentity !== "1") return { error: "Confirme que o resultado é deste paciente." };

  const exam = await loadExam(user, parsed.data.id);
  if (!exam) return { error: "Pedido fora do seu acesso." };

  const fileName = parsed.data.fileName.trim();
  const kind = /\.pdf$/i.test(fileName) ? "pdf" : /\.(png|jpe?g|gif|webp)$/i.test(fileName) ? "image" : "text";
  await db.insert(examResults).values({
    companyId: user.companyId,
    clinicId: exam.clinicId,
    requestId: exam.id,
    fileName,
    fileKind: kind,
    value: parsed.data.value?.trim() || null,
    uploadedBy: user.id,
    uploadedByName: user.name,
  });
  await db.update(examRequests).set({ status: "result_received", updatedAt: new Date() }).where(eq(examRequests.id, exam.id));

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "exam.result_upload", targetType: "patient", targetId: exam.patientId, targetLabel: fileName, detail: "Anexou um resultado de exame (notifica o solicitante)" },
  );
  revalidateExam(exam.patientId, exam.id);
  return { ok: true };
}

// ---- Revisão clínica (médico) ----------------------------------------------
export async function markExamReviewed(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const exam = await loadExam(user, String(formData.get("id") ?? ""));
  if (!exam) return;
  if (exam.status !== "result_received") return;
  const abnormal = formData.get("abnormal") === "1";
  const critical = formData.get("critical") === "1";
  await db
    .update(examRequests)
    .set({ status: "reviewed", abnormal, critical, reviewedAt: new Date(), reviewedBy: user.id, updatedAt: new Date() })
    .where(eq(examRequests.id, exam.id));

  // Crítico: alerta persistente + trilha. A tarefa de alta prioridade entra
  // quando o módulo de tarefas (spec 10) existir; por ora fica o alerta/auditoria.
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: critical ? "exam.reviewed_critical" : "exam.reviewed", targetType: "patient", targetId: exam.patientId, targetLabel: exam.id.slice(0, 8), detail: critical ? "Revisou um exame e marcou como crítico" : "Revisou um exame" },
  );
  revalidateExam(exam.patientId, exam.id);
}

// ---- Enviar o PEDIDO ao laboratório/paciente (operador) ---------------------
export async function sendExamRequest(formData: FormData): Promise<void> {
  const user = await requireOperator();
  const target = String(formData.get("target") ?? "lab");
  const exam = await loadExam(user, String(formData.get("id") ?? ""));
  if (!exam) return;
  const patient = await ownedPatient(user, exam.patientId);
  if (!patient) return;

  if (target === "patient" && patient.consentStatus !== "granted") {
    await db.update(examRequests).set({ sendResult: "pedido ao paciente bloqueado: sem consentimento", updatedAt: new Date() }).where(eq(examRequests.id, exam.id));
    revalidateExam(exam.patientId, exam.id);
    return;
  }
  await db
    .update(examRequests)
    .set(target === "patient" ? { sentToPatientAt: new Date(), sendResult: "pedido enviado ao paciente", updatedAt: new Date() } : { sentToLabAt: new Date(), sendResult: "pedido enviado ao laboratório", updatedAt: new Date() })
    .where(eq(examRequests.id, exam.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "exam.send_request", targetType: "patient", targetId: exam.patientId, targetLabel: target, detail: `Enviou o pedido de exame (${target})` },
  );
  revalidateExam(exam.patientId, exam.id);
}

// ---- Entregar o RESULTADO ao paciente (médico; consentido e revisado) -------
export async function sendExamResultToPatient(formData: FormData): Promise<void> {
  const user = await requireDoctor();
  const exam = await loadExam(user, String(formData.get("id") ?? ""));
  if (!exam) return;
  const patient = await ownedPatient(user, exam.patientId);
  if (!patient) return;

  if (patient.consentStatus !== "granted") {
    await db.update(examRequests).set({ sendResult: "resultado não enviado: sem consentimento", updatedAt: new Date() }).where(eq(examRequests.id, exam.id));
    revalidateExam(exam.patientId, exam.id);
    return;
  }
  // Resultado sensível (alterado/crítico) só vai ao paciente após revisão clínica.
  if ((exam.abnormal || exam.critical) && exam.status !== "reviewed") {
    await db.update(examRequests).set({ sendResult: "resultado alterado retido até a revisão clínica", updatedAt: new Date() }).where(eq(examRequests.id, exam.id));
    revalidateExam(exam.patientId, exam.id);
    return;
  }
  await db
    .update(examRequests)
    .set({ sentToPatientAt: new Date(), sendResult: "resultado entregue ao paciente", updatedAt: new Date() })
    .where(eq(examRequests.id, exam.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "exam.send_result", targetType: "patient", targetId: exam.patientId, targetLabel: patient.name, detail: "Entregou o resultado ao paciente" },
  );
  revalidateExam(exam.patientId, exam.id);
}
