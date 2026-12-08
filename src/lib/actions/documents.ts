"use server";

import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { documents, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isAllowedFile, isKnownCategory, isAdministrativeCategory, kindForFile, MAX_DOC_KB } from "@/lib/documents";
import type { CurrentUser } from "@/lib/auth";

export type DocState = { error?: string; ok?: boolean; info?: string } | undefined;

const CLINICAL = new Set(["doctor", "admin", "owner"]);

// Perfil clínico gerencia tudo; o balcão (com patients.view) só mexe em
// documentos administrativos (spec 8.6).
async function requireUploader(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  return user;
}
async function requireClinical(): Promise<CurrentUser> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (!CLINICAL.has(user.role)) throw new Error("Apenas o perfil clínico gerencia este documento.");
  return user;
}
function canSeeClinical(user: CurrentUser): boolean {
  return CLINICAL.has(user.role);
}

async function ownedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name })
    .from(patients)
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0];
}
async function loadDoc(user: CurrentUser, id: string) {
  const rows = await db
    .select()
    .from(documents)
    .where(and(eq(documents.id, id), tenantFilter(user, documents.companyId, documents.clinicId)))
    .limit(1);
  return rows[0];
}
function revalidateDocs(patientId: string) {
  revalidatePath(`/pacientes/${patientId}/prontuario`);
  revalidatePath(`/pacientes/${patientId}/prontuario/documentos`);
}

const uploadSchema = z.object({
  patientId: z.string().uuid(),
  fileName: z.string().trim().min(1, "Informe o arquivo."),
  category: z.string().trim().min(1, "Escolha uma categoria."),
  sizeKb: z.coerce.number().int().min(0).max(999999).optional(),
  note: z.string().trim().optional(),
});

// Valida tipo e tamanho, "escaneia" (simulado) e registra o documento.
export async function uploadDocument(_prev: DocState, formData: FormData): Promise<DocState> {
  const user = await requireUploader();
  const parsed = uploadSchema.safeParse({
    patientId: formData.get("patientId"),
    fileName: formData.get("fileName"),
    category: formData.get("category"),
    sizeKb: formData.get("sizeKb") || undefined,
    note: formData.get("note") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const fileName = parsed.data.fileName;
  if (!isAllowedFile(fileName)) return { error: "Tipo de arquivo não permitido. Use PDF, imagem ou documento de texto." };
  const sizeKb = parsed.data.sizeKb ?? 0;
  if (sizeKb > MAX_DOC_KB) return { error: "Arquivo acima do limite de 20 MB." };
  if (!isKnownCategory(parsed.data.category)) return { error: "Categoria inválida." };

  const administrative = isAdministrativeCategory(parsed.data.category);
  // O balcão só envia documentos administrativos.
  if (!canSeeClinical(user) && !administrative) {
    return { error: "O seu perfil só pode enviar documentos administrativos." };
  }

  const patient = await ownedPatient(user, parsed.data.patientId);
  if (!patient) return { error: "Paciente fora do seu acesso." };

  await db.insert(documents).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    fileName,
    kind: kindForFile(fileName),
    category: parsed.data.category,
    administrative,
    source: "uploaded",
    sizeKb,
    note: parsed.data.note || null,
    uploadedBy: user.id,
    uploadedByName: user.name,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.upload", targetType: "patient", targetId: patient.id, targetLabel: fileName, detail: `Enviou documento (${parsed.data.category}) — verificado` },
  );
  revalidateDocs(patient.id);
  return { ok: true, info: "Arquivo verificado e anexado ao prontuário." };
}

// Recategoriza (perfil clínico; administrativos podem ser ajustados pelo balcão).
export async function recategorizeDocument(formData: FormData): Promise<void> {
  const user = await requireUploader();
  const doc = await loadDoc(user, String(formData.get("id") ?? ""));
  if (!doc || doc.deletedAt) return;
  const category = String(formData.get("category") ?? "");
  if (!isKnownCategory(category)) return;
  const administrative = isAdministrativeCategory(category);
  // Balcão só mexe no que é administrativo e só o mantém administrativo.
  if (!canSeeClinical(user) && (!doc.administrative || !administrative)) return;
  await db.update(documents).set({ category, administrative }).where(eq(documents.id, doc.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.recategorize", targetType: "patient", targetId: doc.patientId, targetLabel: doc.fileName, detail: `Recategorizou para ${category}` },
  );
  revalidateDocs(doc.patientId);
}

// Substitui por uma nova versão (versionamento, spec 8.6).
export async function replaceDocument(_prev: DocState, formData: FormData): Promise<DocState> {
  const user = await requireUploader();
  const doc = await loadDoc(user, String(formData.get("id") ?? ""));
  if (!doc || doc.deletedAt) return { error: "Documento fora do seu acesso." };
  if (!canSeeClinical(user) && !doc.administrative) return { error: "O seu perfil só substitui documentos administrativos." };

  const fileName = String(formData.get("fileName") ?? "").trim();
  if (!fileName) return { error: "Informe o novo arquivo." };
  if (!isAllowedFile(fileName)) return { error: "Tipo de arquivo não permitido." };
  const sizeKb = Number(formData.get("sizeKb") ?? 0) || 0;
  if (sizeKb > MAX_DOC_KB) return { error: "Arquivo acima do limite de 20 MB." };

  const [created] = await db
    .insert(documents)
    .values({
      companyId: doc.companyId,
      clinicId: doc.clinicId,
      patientId: doc.patientId,
      fileName,
      kind: kindForFile(fileName),
      category: doc.category,
      administrative: doc.administrative,
      source: doc.source,
      sizeKb,
      note: doc.note,
      version: doc.version + 1,
      uploadedBy: user.id,
      uploadedByName: user.name,
    })
    .returning({ id: documents.id });

  await db.update(documents).set({ supersededById: created.id, supersededAt: new Date() }).where(eq(documents.id, doc.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.replace", targetType: "patient", targetId: doc.patientId, targetLabel: fileName, detail: `Substituiu o documento (versão ${doc.version + 1})` },
  );
  revalidateDocs(doc.patientId);
  return { ok: true, info: `Nova versão (v${doc.version + 1}) registrada.` };
}

// Exclusão com retenção (LGPD): esconde da galeria, mantém a trilha.
export async function deleteDocument(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const doc = await loadDoc(user, String(formData.get("id") ?? ""));
  if (!doc || doc.deletedAt) return;
  await db.update(documents).set({ deletedAt: new Date(), deletedBy: user.id }).where(eq(documents.id, doc.id));
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.delete", targetType: "patient", targetId: doc.patientId, targetLabel: doc.fileName, detail: "Excluiu um documento (retido conforme a política de retenção)" },
  );
  revalidateDocs(doc.patientId);
}

// Download auditado (o arquivo real vem com o módulo de arquivos).
export async function recordDownload(_prev: DocState, formData: FormData): Promise<DocState> {
  const user = await requireUploader();
  const doc = await loadDoc(user, String(formData.get("id") ?? ""));
  if (!doc || doc.deletedAt) return { error: "Documento indisponível." };
  if (!canSeeClinical(user) && !doc.administrative) return { error: "Sem acesso a este documento." };
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.download", targetType: "patient", targetId: doc.patientId, targetLabel: doc.fileName, detail: "Baixou um documento" },
  );
  return { ok: true, info: `Download de ${doc.fileName} registrado (auditado).` };
}

// Anexa ao prontuário um arquivo enviado pelo paciente no inbox (spec 8.6):
// com permissão clínica, notifica o clínico (simulado) e fica auditado.
export async function attachFromInbox(_prev: DocState, formData: FormData): Promise<DocState> {
  const user = await requireClinical();
  const patientId = String(formData.get("patientId") ?? "");
  const fileName = String(formData.get("fileName") ?? "").trim();
  const category = String(formData.get("category") ?? "Outro (clínico)");
  if (!fileName) return { error: "Informe o arquivo recebido." };
  if (!isAllowedFile(fileName)) return { error: "Tipo de arquivo não permitido." };
  if (!isKnownCategory(category)) return { error: "Categoria inválida." };
  const patient = await ownedPatient(user, patientId);
  if (!patient) return { error: "Paciente fora do seu acesso." };

  await db.insert(documents).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId: patient.id,
    fileName,
    kind: kindForFile(fileName),
    category,
    administrative: isAdministrativeCategory(category),
    source: "inbox",
    sizeKb: Number(formData.get("sizeKb") ?? 0) || 0,
    note: "Arquivo enviado pelo paciente pelo inbox.",
    uploadedBy: user.id,
    uploadedByName: user.name,
  });
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.attach_inbox", targetType: "patient", targetId: patient.id, targetLabel: fileName, detail: "Anexou ao prontuário um arquivo recebido do paciente (notifica o clínico)" },
  );
  revalidateDocs(patient.id);
  return { ok: true, info: "Arquivo do paciente anexado ao prontuário." };
}
