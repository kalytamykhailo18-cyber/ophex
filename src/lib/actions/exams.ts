"use server";

import { z } from "zod";
import { and, eq, isNull, ne } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { examRequests, examItems, examResults, patients, tasks, taskWatchers } from "@/db/schema";
import { requireUser, assertCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { emitNotification } from "@/lib/notify";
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
    .select({ id: patients.id, clinicId: patients.clinicId, name: patients.name, consentStatus: patients.consentStatus, lgpd: patients.lgpdStatus })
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
  // Titular anonimizado (LGPD §12): prontuário em leitura; não abre pedido de exame
  // numa ficha apagada. Cobre POST direto (a página já esconde a autoria).
  if (patient.lgpd === "anonymized") redirect(`/pacientes/${patient.id}/prontuario?err=anonimizado`);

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
  // Insere sob a trava da linha do pedido (FOR UPDATE) re-checando status="requested":
  // o exam.status acima é leitura anterior à escrita. Sem a trava, um advanceExamStatus
  // concorrente (operador, OUTRO papel) podia mover o pedido para "collected" entre a
  // leitura e o insert, e o item caía num pedido já coletado — item sem amostra.
  // Espelha prescriptions.addRxItem.
  const added = await db.transaction(async (tx) => {
    const [cur] = await tx.select({ status: examRequests.status }).from(examRequests).where(eq(examRequests.id, exam.id)).for("update");
    if (!cur || cur.status !== "requested") return false;
    await tx.insert(examItems).values({ companyId: user.companyId, clinicId: exam.clinicId, requestId: exam.id, name });
    await tx.update(examRequests).set({ updatedAt: new Date() }).where(eq(examRequests.id, exam.id));
    return true;
  });
  if (!added) return { error: "O pedido já saiu da edição." };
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
  // Remove sob a trava da linha do pedido (FOR UPDATE) re-checando status="requested",
  // em paridade com addExamItem/prescriptions.removeRxItem: o status lido é anterior à
  // escrita, e um advanceExamStatus concorrente não pode deixar remover item de um
  // pedido já coletado.
  await db.transaction(async (tx) => {
    const [cur] = await tx.select({ status: examRequests.status }).from(examRequests).where(eq(examRequests.id, exam.id)).for("update");
    if (!cur || cur.status !== "requested") return;
    await tx.delete(examItems).where(eq(examItems.id, row.id));
  });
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
  // Mesma trava do addExamItem: não aplica um painel inteiro num pedido que saiu de
  // "requested" por um advanceExamStatus concorrente.
  await db.transaction(async (tx) => {
    const [cur] = await tx.select({ status: examRequests.status }).from(examRequests).where(eq(examRequests.id, exam.id)).for("update");
    if (!cur || cur.status !== "requested") return;
    await tx.insert(examItems).values(panel.items.map((name) => ({ companyId: user.companyId, clinicId: exam.clinicId, requestId: exam.id, name })));
  });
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
  // Avanço condicionado ao estado lido (RETURNING): dois cliques simultâneos não
  // avançam/auditam duas vezes, e não sobrepõe um estado mudado em paralelo.
  const advanced = await db
    .update(examRequests)
    .set({ status: next as typeof exam.status, updatedAt: new Date() })
    .where(and(eq(examRequests.id, exam.id), eq(examRequests.status, exam.status)))
    .returning({ id: examRequests.id });
  if (!advanced[0]) return;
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
  // Um resultado recém-anexado precisa ser (re)revisado: volta o status para
  // "result_received". Se o exame JÁ estava "reviewed", a revisão anterior era
  // sobre o resultado antigo — então zera os marcadores de revisão (reviewedAt/
  // reviewedBy/abnormal/critical) para não ficar um estado contraditório (status
  // "resultado recebido" carregando uma revisão antiga) e para o resultado novo
  // de fato passar pela revisão do médico de novo. Sem exame já revisado os campos
  // já são null/false, então o reset é inócuo. Também zera a liberação ao paciente
  // (sentToPatientAt/sendResult): se o resultado anterior já tinha sido liberado, a
  // liberação era do resultado ANTIGO — o novo precisa passar de novo pelo ciclo
  // revisão -> liberação (sendExamResultToPatient exige status "reviewed"), senão o
  // exame mostraria "liberado ao paciente" enquanto um resultado mais novo, não
  // revisado nem liberado, o substitui.
  await db
    .update(examRequests)
    .set({ status: "result_received", reviewedAt: null, reviewedBy: null, abnormal: false, critical: false, sentToPatientAt: null, sendResult: null, updatedAt: new Date() })
    .where(eq(examRequests.id, exam.id));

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
  // Revisão atômica (RETURNING): só a PRIMEIRA revisão vence. Sem isto, duas
  // revisões concorrentes gravavam os flags (alterado/crítico) e o revisor duas
  // vezes — os flags que seguram o envio do resultado alterado ao paciente
  // (sendExamResultToPatient) precisam ser os do revisor autoritativo, não de uma
  // segunda gravação em corrida.
  const reviewed = await db
    .update(examRequests)
    .set({ status: "reviewed", abnormal, critical, reviewedAt: new Date(), reviewedBy: user.id, updatedAt: new Date() })
    .where(and(eq(examRequests.id, exam.id), eq(examRequests.status, "result_received")))
    .returning({ id: examRequests.id });
  if (!reviewed[0]) return;

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: critical ? "exam.reviewed_critical" : "exam.reviewed", targetType: "patient", targetId: exam.patientId, targetLabel: exam.id.slice(0, 8), detail: critical ? "Revisou um exame e marcou como crítico" : "Revisou um exame" },
  );

  // Resultado alterado/crítico (spec 8.7 + 10): abre uma tarefa de revisão para o
  // MÉDICO SOLICITANTE (exam.doctorId) e o avisa. O alerta persistente na tela do
  // pedido não basta — o solicitante pode não estar nela, e um crítico exige
  // conduta rastreável. Prioridade urgente p/ crítico, alta p/ alterado. A tarefa
  // fica ligada ao paciente (abre o registro a partir do cartão). source="clinical"
  // deixa claro no cartão que a origem é o evento clínico, não uma pessoa.
  // A revisão é winner-only (RETURNING acima), então isto roda no máximo uma vez
  // por transição result_received->reviewed; um reenvio de resultado reabre o ciclo
  // e gera uma nova tarefa — que é o comportamento desejado (novo resultado, novo
  // alerta). Falhas aqui não desfazem a revisão: o aviso é efeito colateral.
  if ((critical || abnormal) && exam.doctorId) {
    try {
      const sev = critical ? "crítico" : "alterado";
      const title = `Resultado de exame ${sev} — revisar conduta`;
      const [task] = await db
        .insert(tasks)
        .values({
          companyId: exam.companyId,
          clinicId: exam.clinicId,
          title,
          description: `Exame marcado como ${sev} na revisão clínica. Abra o pedido para ver o resultado e definir a conduta.`,
          priority: critical ? "urgent" : "high",
          type: "result_review",
          assigneeId: exam.doctorId,
          source: "clinical",
          sourceLabel: `Exame ${sev}`,
          linkContactId: exam.patientId,
        })
        .returning({ id: tasks.id });
      if (task) {
        await db.insert(taskWatchers).values({ taskId: task.id, userId: exam.doctorId }).onConflictDoNothing();
        // Aviso ao solicitante pelo canal do módulo de tarefas (recheca tasks.view
        // no destinatário; se o solicitante não tiver a cap, o aviso é descartado em
        // silêncio por design — a tarefa segue existindo no escopo da clínica).
        await emitNotification({
          userId: exam.doctorId,
          companyId: exam.companyId,
          clinicId: exam.clinicId,
          event: "task_assigned",
          title: "Tarefa atribuída a você",
          body: title,
          href: `/tarefas/${task.id}`,
          entityType: "task",
          entityId: task.id,
          dedupeKey: `exam_review:${exam.id}:${task.id}`,
        });
      }
    } catch {
      // Efeito colateral: não derruba a revisão já gravada.
    }
  }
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

// ---- Liberar o RESULTADO ao paciente (médico; consentido e revisado) --------
// "Liberar" (não "entregar"): a ação marca o resultado como disponibilizado ao
// paciente após a revisão clínica; a transmissão em si (portal/retirada) é
// externa. Não afirma uma entrega automática que o sistema não realiza — mesma
// honestidade do seam de campanhas de e-mail ("não simula um envio que não aconteceu").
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
  // O resultado só vai ao paciente APÓS a revisão clínica. O gate antigo só retinha
  // quando abnormal||critical — mas esses flags são setados PELA revisão
  // (markExamReviewed), então um resultado NÃO revisado tem ambos false por padrão e
  // passava como se "normal", entregando ao paciente algo que nenhum clínico avaliou.
  // A tela só mostra o botão em status "reviewed"; o servidor exige o mesmo (fecha o
  // caminho por request forjado / fora da tela). abnormal/critical só existem após a
  // revisão, então exigir "reviewed" cobre o caso sensível por construção.
  if (exam.status !== "reviewed") {
    await db.update(examRequests).set({ sendResult: "resultado retido até a revisão clínica", updatedAt: new Date() }).where(eq(examRequests.id, exam.id));
    revalidateExam(exam.patientId, exam.id);
    return;
  }
  // A liberação é CONDICIONADA ao status ainda "reviewed" (RETURNING), não só à
  // leitura feita acima: entre o loadExam e aqui, um operador pode anexar um
  // resultado NOVO (uploadExamResult), que volta o status para "result_received" e
  // zera sentToPatientAt/revisão. Sem a condição, esta escrita (WHERE só por id)
  // marcaria "liberado para o paciente" sobre um resultado novo NÃO revisado por
  // clínico nenhum — exatamente o caso sensível que o gate acima existe para barrar.
  // Se o estado mudou, retém e não audita uma liberação que não vale mais.
  // O isNull(sentToPatientAt) também torna a liberação IDEMPOTENTE: liberar NÃO muda o
  // status (segue "reviewed"), então sem este termo um duplo clique casava o gate de
  // novo e gravava uma SEGUNDA trilha "Liberou o resultado para o paciente" (e
  // sobrescrevia o sentToPatientAt). Uma re-liberação legítima após um resultado novo
  // continua funcionando: uploadExamResult zera sentToPatientAt (e o status) no ciclo.
  const released = await db
    .update(examRequests)
    .set({ sentToPatientAt: new Date(), sendResult: "resultado liberado para o paciente", updatedAt: new Date() })
    .where(and(eq(examRequests.id, exam.id), eq(examRequests.status, "reviewed"), isNull(examRequests.sentToPatientAt)))
    .returning({ id: examRequests.id });
  if (!released[0]) {
    await db.update(examRequests).set({ sendResult: "resultado retido até a revisão clínica", updatedAt: new Date() }).where(and(eq(examRequests.id, exam.id), ne(examRequests.status, "reviewed")));
    revalidateExam(exam.patientId, exam.id);
    return;
  }
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "exam.send_result", targetType: "patient", targetId: exam.patientId, targetLabel: patient.name, detail: "Liberou o resultado para o paciente" },
  );
  revalidateExam(exam.patientId, exam.id);
}
