import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, desc, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import {
  patients,
  clinics,
  encounters,
  encounterDiagnoses,
  encounterAddenda,
  encounterAiDrafts,
  appointments,
  problems,
  medications,
  users,
} from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { removeDiagnosis } from "@/lib/actions/encounters";
import { VITAL_FIELDS, isOutOfRange } from "@/lib/vitals";
import { aiConfigured } from "@/lib/ai";
import SafetyHeader from "@/components/pacientes/SafetyHeader";
import EncounterEditor from "@/components/pacientes/EncounterEditor";
import AiAssistPanel from "@/components/pacientes/AiAssistPanel";
import DiagnosisPicker from "@/components/pacientes/DiagnosisPicker";
import AddendumForm from "@/components/pacientes/AddendumForm";
import PrintRecordButton from "@/components/pacientes/PrintRecordButton";
import { IconX } from "@/components/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Atendimento" };

// happenedAt (timestamptz defaultNow), signedAt, createdAt de adendo e a data de
// retorno (happenedAt + returnInDays) são instantes REAIS: renderiza no fuso da
// clínica (Brasília), senão sairiam ~3h adiantados / com dia errado perto da
// meia-noite. O startsAt da consulta aqui é só usado p/ status (nunca exibido),
// então não há horário flutuante a preservar nesta página.
const dtime = (d: Date) =>
  d.toLocaleString("pt-BR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

const ddate = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" });

const SECTIONS: { key: "subjective" | "objective" | "assessment" | "plan"; label: string }[] = [
  { key: "subjective", label: "Subjetivo" },
  { key: "objective", label: "Objetivo" },
  { key: "assessment", label: "Avaliação" },
  { key: "plan", label: "Conduta" },
];

export default async function EncounterPage({ params }: { params: Promise<{ id: string; encId: string }> }) {
  const { id, encId } = await params;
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

  const canViewClinical = user.role === "doctor" || user.role === "admin" || user.role === "owner";

  const backLink = (
    <BackButton fallbackHref={`/pacientes/${id}/prontuario`} label="Voltar ao prontuário" className="link inline-flex items-center gap-1 text-sm font-medium" />
  );

  // Papéis não-clínicos não abrem o editor de atendimento (spec 8.2).
  if (!canViewClinical) {
    return (
      <div>
        {backLink}
        <div className="mt-3"><SafetyHeader patient={patient} /></div>
        <div className="empty">
          <p className="text-sm font-medium text-ink">Atendimento restrito</p>
          <p className="mt-1 max-w-md text-xs text-muted">O editor de atendimento é exclusivo da equipe clínica.</p>
        </div>
      </div>
    );
  }

  const eRows = await db
    .select()
    .from(encounters)
    .where(and(eq(encounters.id, encId), tenantFilter(user, encounters.companyId, encounters.clinicId)))
    .limit(1);
  const enc = eRows[0];
  if (!enc || enc.patientId !== id) notFound();

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "clinical.encounter.open", targetType: "patient", targetId: id, targetLabel: patient.name, detail: `Abriu um atendimento (${enc.status === "signed" ? "assinado" : "rascunho"})` },
  );

  const isAuthor = user.role === "doctor" && enc.doctorId === user.id;

  const [dxRows, addRows, prevRows, authorRow, apptRow, activeProblems, currentMeds] = await Promise.all([
    db.select().from(encounterDiagnoses).where(eq(encounterDiagnoses.encounterId, enc.id)).orderBy(desc(encounterDiagnoses.createdAt)),
    db.select().from(encounterAddenda).where(eq(encounterAddenda.encounterId, enc.id)).orderBy(desc(encounterAddenda.createdAt)),
    db
      .select({ subjective: encounters.subjective, objective: encounters.objective, assessment: encounters.assessment, plan: encounters.plan })
      .from(encounters)
      .where(and(eq(encounters.patientId, id), eq(encounters.status, "signed"), ne(encounters.id, enc.id), tenantFilter(user, encounters.companyId, encounters.clinicId)))
      .orderBy(desc(encounters.happenedAt))
      .limit(1),
    enc.doctorId
      ? db.select({ name: users.name }).from(users).where(eq(users.id, enc.doctorId)).limit(1)
      : Promise.resolve([] as { name: string }[]),
    enc.appointmentId
      ? db.select({ status: appointments.status, startsAt: appointments.startsAt }).from(appointments).where(eq(appointments.id, enc.appointmentId)).limit(1)
      : Promise.resolve([] as { status: string; startsAt: Date }[]),
    db.select({ label: problems.label, code: problems.code }).from(problems).where(and(eq(problems.patientId, id), eq(problems.status, "active"), tenantFilter(user, problems.companyId, problems.clinicId))).orderBy(desc(problems.createdAt)),
    db.select({ name: medications.name, dose: medications.dose }).from(medications).where(and(eq(medications.patientId, id), eq(medications.status, "current"), tenantFilter(user, medications.companyId, medications.clinicId))).orderBy(desc(medications.createdAt)),
  ]);

  const authorName = authorRow[0]?.name ?? "Profissional";
  const appt = apptRow[0];
  const apptUnsettled = appt && !(appt.status === "confirmed" || appt.status === "done");

  // Rascunho de IA do atendimento (spec 8.9), só para o médico autor em rascunho.
  const aiDraft =
    enc.status === "draft" && isAuthor
      ? (await db.select().from(encounterAiDrafts).where(eq(encounterAiDrafts.encounterId, enc.id)).limit(1))[0] ?? null
      : null;

  const rightRail = (
    <div className="stagger-cards space-y-4">
      <div className="card card-pad">
        <h2 className="text-sm font-semibold text-ink">Problemas ativos</h2>
        {activeProblems.length === 0 ? (
          <p className="mt-2 text-xs text-muted">Nenhum.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm text-ink">
            {activeProblems.map((p, i) => (
              <li key={i}>{p.label}{p.code ? <span className="ml-1 text-xs text-faint">{p.code}</span> : null}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="card card-pad">
        <h2 className="text-sm font-semibold text-ink">Medicações em uso</h2>
        {currentMeds.length === 0 ? (
          <p className="mt-2 text-xs text-muted">Nenhuma.</p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm text-ink">
            {currentMeds.map((m, i) => (
              <li key={i}>{m.name}{m.dose ? <span className="ml-1 text-xs text-faint">{m.dose}</span> : null}</li>
            ))}
          </ul>
        )}
      </div>
      {prevRows[0] ? (
        <div className="card card-pad">
          <h2 className="text-sm font-semibold text-ink">Atendimento anterior</h2>
          <p className="mt-1 text-xs text-muted line-clamp-4 whitespace-pre-wrap">
            {prevRows[0].assessment?.trim() || prevRows[0].plan?.trim() || prevRows[0].subjective?.trim() || "Sem seções preenchidas."}
          </p>
        </div>
      ) : null}
    </div>
  );

  const diagnosesCard = (
    <div className="card card-pad">
      <h2 className="text-sm font-semibold text-ink">Diagnósticos (CID-10)</h2>
      {dxRows.length === 0 ? (
        <p className="mt-2 text-xs text-muted">Nenhum diagnóstico codificado.</p>
      ) : (
        <ul className="mt-2 space-y-1">
          {dxRows.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-2 text-sm">
              <span><span className="badge badge-muted">{d.code}</span> <span className="text-ink">{d.label}</span></span>
              {isAuthor && enc.status === "draft" ? (
                <form action={removeDiagnosis}>
                  <input type="hidden" name="dxId" value={d.id} />
                  <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="" title="Remover" aria-label="Remover diagnóstico"><IconX className="h-4 w-4" /></SubmitButton>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {isAuthor && enc.status === "draft" ? <div className="mt-3 border-t border-line pt-3"><DiagnosisPicker encounterId={enc.id} /></div> : null}
    </div>
  );

  return (
    <div className="stagger">
      {backLink}
      {/* Cabeçalho só da impressão (§467): contexto da nota na folha. */}
      <div className="print-only mb-4">
        <h1 className="text-lg font-bold text-ink">Atendimento — {patient.name}</h1>
        <p className="text-xs text-muted">
          {patient.clinicName} · {dtime(enc.happenedAt)} · {authorName}
          {enc.status === "signed" ? " · Assinado" : " · Rascunho"}
        </p>
      </div>
      <div className="mt-3">
        <SafetyHeader
          patient={patient}
          right={
            <div className="flex items-center gap-2">
              <span className={`badge ${enc.status === "signed" ? "badge-success" : "badge-warn"}`}>{enc.status === "signed" ? "Assinado" : "Rascunho"}</span>
              {enc.status === "signed" ? <PrintRecordButton label="Imprimir atendimento" /> : null}
            </div>
          }
        />
      </div>

      {apptUnsettled ? (
        <div className="anim-field mb-4 rounded-xl border border-warn/30 bg-warn-50 px-4 py-2.5 text-sm text-warn">
          Este atendimento está ligado a uma consulta ainda não confirmada/paga. O registro clínico é independente do faturamento e pode ser assinado assim mesmo.
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-4">
          {enc.status === "draft" && isAuthor ? (
            <>
              <AiAssistPanel
                encounterId={enc.id}
                aiOn={aiConfigured()}
                draft={
                  aiDraft
                    ? {
                        consentCaptured: aiDraft.consentCaptured,
                        status: aiDraft.status,
                        transcript: aiDraft.transcript,
                        draftSubjective: aiDraft.draftSubjective,
                        draftObjective: aiDraft.draftObjective,
                        draftAssessment: aiDraft.draftAssessment,
                        draftPlan: aiDraft.draftPlan,
                        flagged: aiDraft.flagged,
                        model: aiDraft.model,
                      }
                    : null
                }
              />
              <EncounterEditor
                key={aiDraft?.acceptedAt ? aiDraft.acceptedAt.toISOString() : "edit"}
                id={enc.id}
                initial={{
                  complaint: enc.complaint ?? "",
                  subjective: enc.subjective ?? "",
                  objective: enc.objective ?? "",
                  assessment: enc.assessment ?? "",
                  plan: enc.plan ?? "",
                  vitals: enc.vitals ?? {},
                  returnInDays: enc.returnInDays != null ? String(enc.returnInDays) : "",
                }}
                previous={
                  prevRows[0]
                    ? {
                        subjective: prevRows[0].subjective ?? "",
                        objective: prevRows[0].objective ?? "",
                        assessment: prevRows[0].assessment ?? "",
                        plan: prevRows[0].plan ?? "",
                      }
                    : null
                }
              />
              {diagnosesCard}
            </>
          ) : (
            <>
              {enc.status === "draft" ? (
                <div className="anim-field rounded-xl border border-warn/30 bg-warn-50 px-4 py-2.5 text-sm text-warn">
                  Rascunho em edição por {authorName}. Apenas o autor edita este atendimento.
                </div>
              ) : (
                <div className="rounded-xl border border-line bg-surface-2 px-4 py-2.5 text-xs text-muted">
                  Assinado por {authorName}{enc.signedAt ? ` em ${dtime(enc.signedAt)}` : ""}. Registro bloqueado; alterações entram como adendo.
                </div>
              )}

              <div className="card card-pad">
                {enc.complaint ? <div className="text-sm font-semibold text-ink">{enc.complaint}</div> : null}
                {enc.vitals && Object.keys(enc.vitals).length ? (
                  <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {VITAL_FIELDS.filter((f) => enc.vitals?.[f.key]).map((f) => {
                      const out = isOutOfRange(f, enc.vitals?.[f.key]);
                      return (
                        <div key={f.key} className={`rounded-lg border px-2 py-1.5 ${out ? "border-danger bg-danger-50" : "border-line"}`}>
                          <div className="text-[11px] text-faint">{f.label}</div>
                          <div className={`text-sm font-medium ${out ? "text-danger" : "text-ink"}`}>{enc.vitals?.[f.key]} {f.unit}</div>
                          {out ? <div className="text-[10px] font-medium text-danger">Fora da faixa ({f.min ?? "–"}–{f.max ?? "–"})</div> : null}
                        </div>
                      );
                    })}
                  </div>
                ) : null}
                <dl className="mt-3 space-y-3">
                  {SECTIONS.map((s) =>
                    enc[s.key]?.trim() ? (
                      <div key={s.key}>
                        <dt className="text-[11px] font-semibold uppercase tracking-wide text-faint">{s.label}</dt>
                        <dd className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed text-ink">{enc[s.key]}</dd>
                      </div>
                    ) : null,
                  )}
                  {enc.notes?.trim() ? (
                    <div>
                      <dt className="text-[11px] font-semibold uppercase tracking-wide text-faint">Evolução</dt>
                      <dd className="mt-0.5 whitespace-pre-wrap text-sm leading-relaxed text-ink">{enc.notes}</dd>
                    </div>
                  ) : null}
                </dl>
                {enc.returnInDays != null ? (
                  <div
                    data-encounter-return
                    data-return-days={enc.returnInDays}
                    className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
                  >
                    <span className="text-[11px] font-semibold uppercase tracking-wide text-faint">Retorno recomendado</span>
                    <span className="text-ink">
                      em {enc.returnInDays} {enc.returnInDays === 1 ? "dia" : "dias"}
                      <span className="ml-1 text-muted">
                        (a partir de {ddate(new Date(enc.happenedAt.getTime() + enc.returnInDays * 86400000))})
                      </span>
                    </span>
                  </div>
                ) : null}
              </div>

              {diagnosesCard}

              {enc.status === "signed" ? (
                <div className="card card-pad">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-ink">Adendos</h2>
                    {user.role === "doctor" ? <AddendumForm encounterId={enc.id} /> : null}
                  </div>
                  {addRows.length === 0 ? (
                    <p className="mt-2 text-xs text-muted">Nenhum adendo.</p>
                  ) : (
                    <ul className="mt-3 space-y-3">
                      {addRows.map((a) => (
                        <li key={a.id} className="border-l-2 border-line pl-3">
                          <div className="text-[11px] text-faint">{a.authorName} · {dtime(a.createdAt)}</div>
                          <p className="mt-0.5 whitespace-pre-wrap text-sm text-ink">{a.text}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : null}
            </>
          )}
        </div>

        {rightRail}
      </div>
    </div>
  );
}
