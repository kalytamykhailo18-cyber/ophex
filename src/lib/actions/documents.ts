"use server";

import { z } from "zod";
import { and, eq, isNull } from "drizzle-orm";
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
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, lgpd: patients.lgpdStatus })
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
  // Titular anonimizado (LGPD §12): ficha preservada só para leitura. Enviar um novo
  // documento (que pode reintroduzir PII, ex.: um RG digitalizado) contraria a erasure.
  // Recusa visível (a página já esconde a autoria; isto cobre POST direto).
  if (patient.lgpd === "anonymized") return { error: "Titular anonimizado (LGPD): a ficha fica em leitura e não aceita novos documentos." };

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
// Devolve um resultado discriminado (DocState) para o cliente mostrar o
// desfecho real — recusa por escopo, por exclusão em paralelo (retenção LGPD)
// ou por permissão não pode virar um "recategorizado" falso (§2).
export async function recategorizeDocument(formData: FormData): Promise<DocState> {
  const user = await requireUploader();
  const doc = await loadDoc(user, String(formData.get("id") ?? ""));
  if (!doc) return { error: "Documento fora do seu acesso." };
  if (doc.deletedAt) return { error: "Este documento foi excluído e não pode ser recategorizado." };
  const category = String(formData.get("category") ?? "");
  if (!isKnownCategory(category)) return { error: "Categoria inválida." };
  const administrative = isAdministrativeCategory(category);
  // Balcão só mexe no que é administrativo e só o mantém administrativo.
  if (!canSeeClinical(user) && (!doc.administrative || !administrative)) {
    return { error: "O seu perfil só ajusta documentos administrativos." };
  }
  // Sem mudança (reselecionar a MESMA categoria / duplo-clique): não reescreve nem
  // grava uma trilha falsa "Recategorizou para ...". administrative deriva da
  // categoria, então categoria igual já garante administrative igual.
  if (category === doc.category) {
    revalidateDocs(doc.patientId);
    return { info: "A categoria já era essa." };
  }
  // Condiciona a escrita a AINDA não excluído (isNull(deletedAt) + RETURNING), como
  // replaceDocument relê deletedAt sob a trava: o doc.deletedAt lido acima é anterior
  // à escrita. Sem isto, uma exclusão (retenção LGPD) ocorrida entre o loadDoc e esta
  // escrita era ignorada — recategorizava E auditava atividade sobre um documento já
  // oculto pela retenção. Só quem de fato alterou um documento vivo audita.
  const moved = await db
    .update(documents)
    .set({ category, administrative })
    .where(and(eq(documents.id, doc.id), isNull(documents.deletedAt)))
    .returning({ id: documents.id });
  if (moved.length === 0) {
    revalidateDocs(doc.patientId);
    return { error: "O documento foi excluído enquanto você editava. Atualizamos a tela." };
  }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.recategorize", targetType: "patient", targetId: doc.patientId, targetLabel: doc.fileName, detail: `Recategorizou para ${category}` },
  );
  revalidateDocs(doc.patientId);
  return { ok: true };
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

  // Versionamento atômico sob a trava da linha original (FOR UPDATE): só substitui
  // se o documento AINDA é a versão atual (supersededById nulo) e relê a versão sob
  // a trava. Sem isso, dois "Substituir" simultâneos — ou uma aba velha apontando
  // uma versão já substituída — criavam DUAS "v(N+1)" e sobrescreviam o elo de
  // versão da original (cadeia quebrada). O 2o pedido espera na trava, vê a original
  // já substituída e desiste sem criar uma versão órfã.
  const outcome = await db.transaction(async (tx) => {
    const [cur] = await tx
      .select({ version: documents.version, supersededById: documents.supersededById, deletedAt: documents.deletedAt })
      .from(documents)
      .where(eq(documents.id, doc.id))
      .for("update");
    if (!cur || cur.supersededById) return { stale: "superseded" as const };
    // Também relê deletedAt SOB a trava: deleteDocument marca deletedAt sem tocar
    // supersededById, então uma exclusão ocorrida entre o loadDoc e esta transação
    // deixaria o check de supersededById passar e criaria uma "nova versão" (deletedAt
    // nulo, visível) de um documento JÁ EXCLUÍDO — ressuscitando na galeria algo que
    // a retenção LGPD mandou esconder. Tratar o excluído como estado terminal.
    if (cur.deletedAt) return { stale: "deleted" as const };
    const [created] = await tx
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
        version: cur.version + 1,
        uploadedBy: user.id,
        uploadedByName: user.name,
      })
      .returning({ id: documents.id, version: documents.version });
    await tx.update(documents).set({ supersededById: created.id, supersededAt: new Date() }).where(eq(documents.id, doc.id));
    return { stale: null, version: created.version };
  });
  if (outcome.stale === "deleted") return { error: "Este documento foi excluído e não pode ser substituído." };
  if (outcome.stale) return { error: "Este documento já foi substituído por uma versão mais recente." };

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "document.replace", targetType: "patient", targetId: doc.patientId, targetLabel: fileName, detail: `Substituiu o documento (versão ${outcome.version})` },
  );
  revalidateDocs(doc.patientId);
  return { ok: true, info: `Nova versão (v${outcome.version}) registrada.` };
}

// Exclusão com retenção (LGPD): esconde da galeria, mantém a trilha.
export async function deleteDocument(formData: FormData): Promise<void> {
  const user = await requireClinical();
  const doc = await loadDoc(user, String(formData.get("id") ?? ""));
  if (!doc || doc.deletedAt) return;
  // Exclusão condicionada a AINDA não estar excluído (isNull + RETURNING): o
  // doc.deletedAt lido acima é anterior à escrita. Sem a trava, dois cliques (ou
  // dois usuários ao mesmo tempo) reescreviam deletedAt/deletedBy — o segundo
  // sobrepunha a autoria e o instante do PRIMEIRO que excluiu, justamente o que a
  // trilha de retenção (LGPD) precisa preservar — e auditavam duas vezes. Só o
  // vencedor reescreve e registra.
  const won = await db
    .update(documents)
    .set({ deletedAt: new Date(), deletedBy: user.id })
    .where(and(eq(documents.id, doc.id), isNull(documents.deletedAt)))
    .returning({ id: documents.id });
  if (won.length === 0) return;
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
