import Link from "next/link";
import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, examRequests, examItems, examResults, users } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import {
  removeExamItem,
  applyExamPanel,
  advanceExamStatus,
  markExamReviewed,
  sendExamRequest,
  sendExamResultToPatient,
} from "@/lib/actions/exams";
import { examStatusLabel, examStatusBadge, examPriorityLabel, nextExamStatus, EXAM_PANELS } from "@/lib/exams";
import SafetyHeader from "@/components/pacientes/SafetyHeader";
import { ExamItemForm, ExamMetaForm, ExamResultUpload } from "@/components/pacientes/ExamForms";
import { PrintButton } from "@/components/pacientes/RxForms";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconX } from "@/components/icons";

export const metadata = { title: "Exame" };

const dtime = (d: Date) =>
  d.toLocaleString("pt-BR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

export default async function ExamPage({ params }: { params: Promise<{ id: string; examId: string }> }) {
  const { id, examId } = await params;
  const user = await requireUser();
  await requireCap(user, "patients.view");

  const pRows = await db
    .select({
      name: patients.name,
      sex: patients.sex,
      birthDate: patients.birthDate,
      allergies: patients.allergies,
      riskFlags: patients.riskFlags,
      payerType: patients.payerType,
      insuranceName: patients.insuranceName,
      responsibleName: patients.responsibleName,
      responsiblePhone: patients.responsiblePhone,
      consentStatus: patients.consentStatus,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  const patient = pRows[0];
  if (!patient) notFound();

  const eRows = await db
    .select()
    .from(examRequests)
    .where(and(eq(examRequests.id, examId), tenantFilter(user, examRequests.companyId, examRequests.clinicId)))
    .limit(1);
  const exam = eRows[0];
  if (!exam || exam.patientId !== id) notFound();

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "exam.open", targetType: "patient", targetId: id, targetLabel: patient.name, detail: `Abriu um pedido de exame (${examStatusLabel[exam.status]})` },
  );

  const [items, results, doctorRow] = await Promise.all([
    db.select().from(examItems).where(eq(examItems.requestId, exam.id)).orderBy(examItems.createdAt),
    db.select().from(examResults).where(eq(examResults.requestId, exam.id)).orderBy(desc(examResults.createdAt)),
    exam.doctorId ? db.select({ name: users.name }).from(users).where(eq(users.id, exam.doctorId)).limit(1) : Promise.resolve([] as { name: string }[]),
  ]);

  const isDoctor = user.role === "doctor";
  const isAuthor = isDoctor && exam.doctorId === user.id;
  const canEdit = isAuthor && exam.status === "requested";
  const next = nextExamStatus(exam.status);
  const doctorName = doctorRow[0]?.name ?? "Profissional";

  const backLink = (
    <BackButton fallbackHref={`/pacientes/${id}/prontuario`} label="Voltar ao prontuário" className="link inline-flex items-center gap-1 text-sm font-medium" />
  );

  return (
    <div className="stagger">
      {backLink}
      <div className="mt-3">
        <SafetyHeader
          patient={patient}
          right={<span className={`badge ${examStatusBadge[exam.status]}`}>{examStatusLabel[exam.status]}</span>}
        />
      </div>

      {exam.critical ? (
        <div className="anim-field mb-4 rounded-xl border border-danger/30 bg-danger-50 px-4 py-2.5 text-sm font-semibold text-danger">
          Resultado crítico — exige conduta imediata. Uma tarefa urgente foi aberta e o médico solicitante foi avisado.
        </div>
      ) : exam.abnormal ? (
        <div className="anim-field mb-4 rounded-xl border border-warn/30 bg-warn-50 px-4 py-2.5 text-sm text-warn">Resultado alterado — requer atenção clínica. Uma tarefa foi aberta e o médico solicitante foi avisado.</div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-4">
          {/* Documento do pedido */}
          <div className="card card-pad">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title">Pedido de exame</h2>
              <PrintButton />
            </div>
            <div className="mt-2 border-b border-line pb-2 text-xs text-faint">
              {patient.clinicName} · {doctorName} · prioridade {examPriorityLabel[exam.priority]} · {dtime(exam.createdAt)}
            </div>
            {exam.indication ? <p className="mt-2 text-sm text-ink"><span className="text-faint">Indicação:</span> {exam.indication}</p> : null}
            <ul className="mt-3 space-y-1">
              {items.length === 0 ? (
                <li className="text-sm text-muted">Nenhum exame adicionado.</li>
              ) : (
                items.map((it) => (
                  <li key={it.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-ink">{it.name}</span>
                    {canEdit ? (
                      <form action={removeExamItem}><input type="hidden" name="itemId" value={it.id} /><SubmitButton className="btn btn-sm btn-ghost" pendingLabel="" title="Remover" aria-label="Remover item do exame"><IconX className="h-4 w-4" /></SubmitButton></form>
                    ) : null}
                  </li>
                ))
              )}
            </ul>
          </div>

          {/* Edição do pedido (autor, enquanto solicitado) */}
          {canEdit ? (
            <div className="card card-pad space-y-3">
              <h3 className="text-sm font-semibold text-ink">Montar o pedido</h3>
              <ExamItemForm examId={exam.id} />
              <form action={applyExamPanel} className="flex items-end gap-2 border-t border-line pt-3">
                <input type="hidden" name="id" value={exam.id} />
                <div className="flex-1">
                  <label className="label">Aplicar painel</label>
                  <select name="panel" required className="select" defaultValue="">
                    <option value="" disabled>Escolher painel</option>
                    {EXAM_PANELS.map((p) => <option key={p.name} value={p.name}>{p.name}</option>)}
                  </select>
                </div>
                <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Aplicando...">Aplicar</SubmitButton>
              </form>
              <div className="border-t border-line pt-3">
                <ExamMetaForm examId={exam.id} indication={exam.indication ?? ""} priority={exam.priority} />
              </div>
            </div>
          ) : null}

          {/* Fluxo e envio do pedido */}
          <div className="card card-pad space-y-3">
            <h3 className="text-sm font-semibold text-ink">Andamento</h3>
            <div className="flex flex-wrap gap-2">
              {next && exam.status !== "reviewed" ? (
                <form action={advanceExamStatus}><input type="hidden" name="id" value={exam.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Marcando...">Marcar {next === "collected" ? "coletado" : "aguardando resultado"}</SubmitButton></form>
              ) : null}
              <form action={sendExamRequest}><input type="hidden" name="id" value={exam.id} /><input type="hidden" name="target" value="lab" /><SubmitButton className={`btn btn-sm ${exam.sentToLabAt ? "btn-ghost" : "btn-outline"}`} pendingLabel="Enviando...">{exam.sentToLabAt ? "Reenviar ao laboratório" : "Enviar pedido ao laboratório"}</SubmitButton></form>
              <form action={sendExamRequest}><input type="hidden" name="id" value={exam.id} /><input type="hidden" name="target" value="patient" /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Enviando...">Enviar pedido ao paciente</SubmitButton></form>
            </div>
            {exam.sentToLabAt ? <p className="text-xs text-muted">Pedido enviado ao laboratório · {dtime(exam.sentToLabAt)}</p> : null}
            {exam.sendResult ? <p className={`text-xs ${exam.sendResult.includes("bloqueado") || exam.sendResult.includes("retido") || exam.sendResult.includes("sem consentimento") ? "text-warn" : "text-success"}`}>{exam.sendResult}</p> : null}
          </div>

          {/* Resultados */}
          <div className="card card-pad space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">Resultados</h3>
              {exam.status !== "reviewed" ? <ExamResultUpload examId={exam.id} /> : null}
            </div>
            {results.length === 0 ? (
              <p className="text-sm text-muted">Nenhum resultado anexado.</p>
            ) : (
              <ul className="space-y-2">
                {results.map((r) => (
                  <li key={r.id} className="rounded-lg border border-line px-3 py-2">
                    <div className="text-sm font-medium text-ink">{r.fileName} <span className="text-[11px] text-faint">({r.fileKind})</span></div>
                    {r.value ? <p className="mt-0.5 whitespace-pre-wrap text-xs text-muted">{r.value}</p> : null}
                    <div className="mt-1 text-[11px] text-faint">Anexado por {r.uploadedByName} · {dtime(r.createdAt)}</div>
                  </li>
                ))}
              </ul>
            )}

            {/* Revisão clínica (médico) */}
            {isDoctor && exam.status === "result_received" ? (
              <form action={markExamReviewed} className="space-y-2 border-t border-line pt-3">
                <input type="hidden" name="id" value={exam.id} />
                <div className="text-sm font-medium text-ink">Revisão clínica</div>
                <label className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" name="abnormal" value="1" className="h-4 w-4 rounded border-line-strong" /> Resultado alterado</label>
                <label className="flex items-center gap-2 text-sm text-danger"><input type="checkbox" name="critical" value="1" className="h-4 w-4 rounded border-line-strong" /> Crítico (exige conduta imediata)</label>
                <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Marcar como revisado</SubmitButton>
              </form>
            ) : null}

            {exam.status === "reviewed" ? (
              <div className="border-t border-line pt-3 text-xs text-muted">
                Revisado{exam.reviewedAt ? ` em ${dtime(exam.reviewedAt)}` : ""}
                {exam.abnormal ? " · alterado" : ""}{exam.critical ? " · crítico" : ""}.
                {isDoctor ? (
                  <form action={sendExamResultToPatient} className="mt-2">
                    <input type="hidden" name="id" value={exam.id} />
                    <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Liberando...">Liberar resultado ao paciente</SubmitButton>
                  </form>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {/* Trilho: andamento e origem */}
        <div className="stagger-cards space-y-4">
          <div className="card card-pad">
            <h2 className="text-sm font-semibold text-ink">Situação</h2>
            <dl className="mt-2 space-y-1.5 text-sm">
              <div className="flex justify-between gap-2"><dt className="text-faint">Estado</dt><dd className="text-ink">{examStatusLabel[exam.status]}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-faint">Prioridade</dt><dd className="text-ink">{examPriorityLabel[exam.priority]}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-faint">Solicitante</dt><dd className="text-ink">{doctorName}</dd></div>
            </dl>
            {exam.encounterId ? (
              <Link href={`/pacientes/${id}/prontuario/atendimento/${exam.encounterId}`} className="mt-2 inline-block link text-xs">Ver atendimento de origem</Link>
            ) : null}
          </div>
          <div className="card card-pad text-xs text-muted">
            Ao revisar um resultado alterado ou crítico, o sistema abre uma tarefa para o médico solicitante (urgente quando crítico) e o avisa na central (spec 8.7 / 10). O alerta na tela é persistente e toda revisão fica auditada.
          </div>
        </div>
      </div>
    </div>
  );
}
