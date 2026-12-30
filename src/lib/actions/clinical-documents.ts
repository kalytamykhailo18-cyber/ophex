"use server";

import { and, eq, inArray, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { documentTemplates, clinicalDocuments, patients } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import type { DocKind } from "@/lib/clinical-documents";

const CFG = "/configuracoes/modelos-documentos";
const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const KINDS = new Set(["certificate", "declaration", "report", "other"]);
const kindOf = (v: string): DocKind => (KINDS.has(v) ? (v as DocKind) : "certificate");

// ---- Modelos (config, gestão) ----------------------------------------------
async function cfgGate() {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  return user;
}

export async function createDocTemplate(formData: FormData): Promise<void> {
  const user = await cfgGate();
  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const kind = kindOf(String(formData.get("kind") ?? ""));
  if (!title || !body) return redirect(`${CFG}?err=dados`);
  await db.insert(documentTemplates).values({ companyId: user.companyId, kind, title, body, createdBy: user.id, createdByName: user.name });
  await logAudit(user, { action: "doc_template.create", targetType: "doc_template", targetLabel: title, detail: `Criou o modelo de documento "${title}".` });
  revalidatePath(CFG);
  redirect(`${CFG}?ok=criado`);
}

export async function updateDocTemplate(formData: FormData): Promise<void> {
  const user = await cfgGate();
  const id = String(formData.get("id") ?? "");
  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const kind = kindOf(String(formData.get("kind") ?? ""));
  if (!id || !title || !body) return redirect(`${CFG}?err=dados`);
  await db.update(documentTemplates).set({ title, body, kind }).where(and(eq(documentTemplates.id, id), eq(documentTemplates.companyId, user.companyId)));
  await logAudit(user, { action: "doc_template.update", targetType: "doc_template", targetId: id, detail: `Editou o modelo "${title}".` });
  revalidatePath(CFG);
  redirect(`${CFG}?ok=salvo`);
}

export async function setDocTemplateActive(formData: FormData): Promise<void> {
  const user = await cfgGate();
  const id = String(formData.get("id") ?? "");
  const active = String(formData.get("active") ?? "") === "true";
  if (!id) return;
  // Só atualiza e audita numa MUDANÇA real de estado (ne(active)) + RETURNING, como
  // os demais toggles de configuração (services.ts setServiceActive, insurers.ts,
  // custom-fields.ts archiveField). Antes era UPDATE incondicional e SEM auditoria:
  // arquivar/reativar um modelo era a única ação de ciclo de vida deste módulo sem
  // trilha (create/update já auditam), e um re-clique ou id de outra empresa (0
  // linhas) não deixava rastro. Arquivar um modelo o tira da emissão de atestados/
  // declarações/relatórios, então a mudança merece registro.
  const changed = await db
    .update(documentTemplates)
    .set({ active })
    .where(and(eq(documentTemplates.id, id), eq(documentTemplates.companyId, user.companyId), ne(documentTemplates.active, active)))
    .returning({ id: documentTemplates.id, title: documentTemplates.title });
  if (changed[0]) {
    await logAudit(user, { action: active ? "doc_template.activate" : "doc_template.archive", targetType: "doc_template", targetId: changed[0].id, targetLabel: changed[0].title, detail: active ? `Reativou o modelo "${changed[0].title}".` : `Arquivou o modelo "${changed[0].title}" (sai da emissão de novos documentos).` });
    revalidatePath(CFG);
  }
  redirect(CFG);
}

// ---- Documentos emitidos (profissional) ------------------------------------
async function doctorAndPatient(patientId: string) {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  if (user.role !== "doctor") return { user, patient: null, denied: true as const };
  const pat = await db.select({ id: patients.id, clinicId: patients.clinicId, lgpd: patients.lgpdStatus }).from(patients).where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId))).limit(1);
  return { user, patient: pat[0] ?? null, denied: false as const };
}
const docsPath = (id: string) => `/pacientes/${id}/prontuario/documentos-clinicos`;

export async function issueClinicalDocument(formData: FormData): Promise<void> {
  const patientId = String(formData.get("patientId") ?? "");
  if (!patientId) return;
  const { user, patient, denied } = await doctorAndPatient(patientId);
  if (denied) redirect(`${docsPath(patientId)}?err=perfil`);
  if (!patient) return;
  // Titular anonimizado (LGPD §12): ficha em leitura; não emite documento clínico
  // novo sobre um registro apagado. Cobre POST direto (a página já esconde a autoria).
  if (patient.lgpd === "anonymized") redirect(`${docsPath(patientId)}?err=anonimizado`);
  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const kind = kindOf(String(formData.get("kind") ?? ""));
  const templateIdRaw = String(formData.get("templateId") ?? "").trim() || null;
  if (!title || !body) return redirect(`${docsPath(patientId)}?err=dados`);
  const ins = await db.insert(clinicalDocuments).values({
    companyId: user.companyId,
    clinicId: patient.clinicId,
    patientId,
    templateId: templateIdRaw,
    kind,
    title,
    body,
    status: "issued",
    issuedBy: user.id,
    issuedByName: user.name,
  }).returning({ id: clinicalDocuments.id });
  await logAudit(user, { action: "clinical_doc.issue", targetType: "patient", targetId: patientId, targetLabel: title, detail: `Emitiu o documento "${title}".` });
  revalidatePath(docsPath(patientId));
  redirect(`${docsPath(patientId)}?doc=${ins[0].id}&ok=emitido`);
}

async function loadDoc(user: Awaited<ReturnType<typeof requireUser>>, id: string) {
  const rows = await db
    .select({ id: clinicalDocuments.id, patientId: clinicalDocuments.patientId, status: clinicalDocuments.status, issuedBy: clinicalDocuments.issuedBy, title: clinicalDocuments.title })
    .from(clinicalDocuments)
    .where(and(eq(clinicalDocuments.id, id), tenantFilter(user, clinicalDocuments.companyId, clinicalDocuments.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

// Envia para assinatura legal (Memed/ICP-Brasil). Fica pendente até o provedor
// confirmar — a assinatura real depende das credenciais do provedor.
export async function requestDocSignature(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const id = String(formData.get("id") ?? "");
  const doc = await loadDoc(user, id);
  if (!doc) return;
  if (user.role !== "doctor" || doc.issuedBy !== user.id) return redirect(`${docsPath(doc.patientId)}?err=perfil`);
  if (doc.status !== "issued" && doc.status !== "signature_failed") return redirect(`${docsPath(doc.patientId)}?doc=${id}`);
  // Transição condicionada ao estado lido (RETURNING): não reabre para assinatura
  // um documento que foi cancelado entre a leitura e a escrita.
  const sent = await db
    .update(clinicalDocuments)
    .set({ status: "signature_pending", signatureProvider: "memed", signatureError: null })
    .where(and(eq(clinicalDocuments.id, id), eq(clinicalDocuments.companyId, user.companyId), inArray(clinicalDocuments.status, ["issued", "signature_failed"])))
    .returning({ id: clinicalDocuments.id });
  if (sent[0]) {
    await logAudit(user, { action: "clinical_doc.sign_request", targetType: "patient", targetId: doc.patientId, detail: `Enviou "${doc.title}" para assinatura.` });
    revalidatePath(docsPath(doc.patientId));
  }
  redirect(`${docsPath(doc.patientId)}?doc=${id}`);
}

// Retorno do provedor de assinatura (SIMULADO). Na integração real estes estados
// chegam por webhook do Memed/ICP-Brasil.
export async function simulateDocSignature(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const id = String(formData.get("id") ?? "");
  const outcome = String(formData.get("outcome") ?? "signed");
  const doc = await loadDoc(user, id);
  if (!doc || doc.status !== "signature_pending") return;
  if (user.role !== "doctor" || doc.issuedBy !== user.id) return redirect(`${docsPath(doc.patientId)}?err=perfil`);
  // Só aplica o retorno do provedor se o documento AINDA está pendente (RETURNING):
  // um documento cancelado/assinado entre a leitura e a escrita não é sobrescrito
  // (um documento clínico cancelado virando "assinado" é um artefato grave).
  if (outcome === "fail") {
    await db
      .update(clinicalDocuments)
      .set({ status: "signature_failed", signatureError: "Certificado indisponível no provedor. Tente novamente." })
      .where(and(eq(clinicalDocuments.id, id), eq(clinicalDocuments.companyId, user.companyId), eq(clinicalDocuments.status, "signature_pending")));
  } else {
    const signed = await db
      .update(clinicalDocuments)
      .set({ status: "signed", signatureRef: `MEMED-${Date.now().toString(36).toUpperCase()}`, signedAt: new Date() })
      .where(and(eq(clinicalDocuments.id, id), eq(clinicalDocuments.companyId, user.companyId), eq(clinicalDocuments.status, "signature_pending")))
      .returning({ id: clinicalDocuments.id });
    if (signed[0]) {
      await logAudit(user, { action: "clinical_doc.signed", targetType: "patient", targetId: doc.patientId, detail: `Documento "${doc.title}" assinado pelo provedor.` });
    }
  }
  revalidatePath(docsPath(doc.patientId));
  redirect(`${docsPath(doc.patientId)}?doc=${id}`);
}

export async function markDocSent(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const id = String(formData.get("id") ?? "");
  const doc = await loadDoc(user, id);
  if (!doc) return;
  // Mesma guarda das demais mutações do documento (assinar/cancelar): só o médico
  // que o emitiu gere o ciclo de vida do documento. A tela já mostra o botão só a
  // médicos (canAuthor), mas o servidor precisa barrar um médico NÃO-emissor (a tela
  // mostra o botão a todos os médicos) e um request forjado por qualquer papel com
  // patients.view — paridade com requestDocSignature/simulateDocSignature/cancel.
  if (user.role !== "doctor" || doc.issuedBy !== user.id) return redirect(`${docsPath(doc.patientId)}?err=perfil`);
  if (doc.status === "cancelled") return redirect(`${docsPath(doc.patientId)}?doc=${id}`);
  // Enviar um documento ao paciente é ação dependente de consentimento (regras §39:
  // "sending a document"; plano §102 send_document "validate the contact's consent
  // before sending"). Mesma régua do caminho irmão de exames (sendExamResultToPatient
  // barra sem consentStatus="granted"): emitir e imprimir para uso do próprio médico
  // não exige consentimento, mas registrar o ENVIO ao paciente, sim. Sem este gate o
  // módulo de documentos clínicos era o único caminho de transmissão ao paciente sem
  // checagem de consentimento. Bloqueia e mostra o motivo (err=consentimento), sem
  // gravar sentAt nem auditar um envio que não deve ocorrer.
  const pc = await db
    .select({ consentStatus: patients.consentStatus })
    .from(patients)
    .where(and(eq(patients.id, doc.patientId), eq(patients.companyId, user.companyId)))
    .limit(1);
  if (pc[0]?.consentStatus !== "granted") return redirect(`${docsPath(doc.patientId)}?doc=${id}&err=consentimento`);
  // Não marca como enviado um documento cancelado em paralelo (condiciona a escrita).
  const marked = await db
    .update(clinicalDocuments)
    .set({ sentAt: new Date() })
    .where(and(eq(clinicalDocuments.id, id), eq(clinicalDocuments.companyId, user.companyId), ne(clinicalDocuments.status, "cancelled")))
    .returning({ id: clinicalDocuments.id });
  if (marked[0]) {
    await logAudit(user, { action: "clinical_doc.sent", targetType: "patient", targetId: doc.patientId, detail: `Registrou envio de "${doc.title}".` });
    revalidatePath(docsPath(doc.patientId));
  }
  redirect(`${docsPath(doc.patientId)}?doc=${id}`);
}

export async function cancelClinicalDocument(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "patients.view");
  const id = String(formData.get("id") ?? "");
  const doc = await loadDoc(user, id);
  if (!doc) return;
  if (user.role !== "doctor" || doc.issuedBy !== user.id) return redirect(`${docsPath(doc.patientId)}?err=perfil`);
  if (doc.status === "cancelled") return;
  // Cancelamento atômico (RETURNING): só o primeiro cancelamento registra a auditoria.
  const cancelled = await db
    .update(clinicalDocuments)
    .set({ status: "cancelled" })
    .where(and(eq(clinicalDocuments.id, id), eq(clinicalDocuments.companyId, user.companyId), ne(clinicalDocuments.status, "cancelled")))
    .returning({ id: clinicalDocuments.id });
  if (!cancelled[0]) return;
  await logAudit(user, { action: "clinical_doc.cancel", targetType: "patient", targetId: doc.patientId, detail: `Cancelou o documento "${doc.title}".` });
  // Sem redirect: o botão cliente dá o aviso e atualiza a página no lugar, deixando
  // o documento visível já como "Cancelado" (o cancelamento é destrutivo e registrado).
  revalidatePath(docsPath(doc.patientId));
}
