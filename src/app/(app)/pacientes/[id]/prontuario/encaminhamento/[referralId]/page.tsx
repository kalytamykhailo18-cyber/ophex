import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, referrals, users } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { acceptReferral, completeReferral, cancelReferral } from "@/lib/actions/referrals";
import { referralStatusLabel, referralStatusBadge, referralTypeLabel, isOpenReferral } from "@/lib/referrals";
import SafetyHeader from "@/components/pacientes/SafetyHeader";
import { PrintButton } from "@/components/pacientes/RxForms";
import { SendExternalForm, DeclineReferralForm } from "@/components/pacientes/ReferralForms";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";

export const metadata = { title: "Encaminhamento" };

const dtime = (d: Date) =>
  d.toLocaleString("pt-BR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

export default async function ReferralPage({ params }: { params: Promise<{ id: string; referralId: string }> }) {
  const { id, referralId } = await params;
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

  // Papéis não-clínicos nunca enxergam o conteúdo clínico do encaminhamento (spec 8.10).
  if (!canViewClinical) {
    return (
      <div>
        {backLink}
        <div className="mt-3"><SafetyHeader patient={patient} /></div>
        <div className="empty">
          <p className="text-sm font-medium text-ink">Encaminhamento restrito</p>
          <p className="mt-1 max-w-md text-xs text-muted">Os encaminhamentos são exclusivos da equipe clínica.</p>
        </div>
      </div>
    );
  }

  const rRows = await db
    .select()
    .from(referrals)
    .where(and(eq(referrals.id, referralId), tenantFilter(user, referrals.companyId, referrals.clinicId)))
    .limit(1);
  const ref = rRows[0];
  if (!ref || ref.patientId !== id) notFound();

  const [fromRow, toRow] = await Promise.all([
    db.select({ name: users.name, specialty: users.specialty, registration: users.registration }).from(users).where(eq(users.id, ref.fromDoctorId)).limit(1),
    ref.toDoctorId ? db.select({ name: users.name, specialty: users.specialty }).from(users).where(eq(users.id, ref.toDoctorId)).limit(1) : Promise.resolve([] as { name: string; specialty: string | null }[]),
  ]);
  const fromDoctor = fromRow[0];
  const toDoctor = toRow[0];

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "referral.open", targetType: "patient", targetId: id, targetLabel: patient.name, detail: `Abriu um encaminhamento ${referralTypeLabel(ref.type).toLowerCase()} (${referralStatusLabel(ref.status)})` },
  );

  const isReferrer = ref.fromDoctorId === user.id;
  const isTarget = ref.type === "internal" && ref.toDoctorId === user.id;
  const destino = ref.type === "internal" ? (toDoctor?.name ?? "Profissional da clínica") : (ref.toExternalName ?? "Externo");

  return (
    <div className="stagger">
      {backLink}
      <div className="mt-3">
        <SafetyHeader
          patient={patient}
          right={<span className={`badge ${referralStatusBadge(ref.status)}`}>{referralStatusLabel(ref.status)}</span>}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-4">
          {/* Documento do encaminhamento (externo imprime como a receita, spec 8.10). */}
          <div className="card card-pad">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title">Encaminhamento {referralTypeLabel(ref.type).toLowerCase()}</h2>
              <div className="flex items-center gap-2">
                {ref.type === "external" && ref.consentConfirmed ? <PrintButton /> : null}
                {isReferrer && isOpenReferral(ref.status) ? (
                  <ConfirmSubmitButton
                    action={cancelReferral}
                    fields={{ referralId: ref.id }}
                    triggerLabel="Cancelar encaminhamento"
                    triggerProps={{ "data-cancel-referral": "yes" }}
                    title="Cancelar este encaminhamento?"
                    description={
                      ref.type === "internal"
                        ? `O encaminhamento a ${destino} é encerrado e o acesso escopado a este paciente é retirado do profissional de destino. A retirada fica registrada na trilha de auditoria. Esta ação não pode ser desfeita.`
                        : `O encaminhamento para ${destino} é encerrado e sai das pendências. Esta ação não pode ser desfeita.`
                    }
                    confirmLabel="Cancelar encaminhamento"
                    cancelLabel="Voltar"
                    successMessage="Encaminhamento cancelado."
                  />
                ) : null}
              </div>
            </div>
            <div className="mt-2 border-b border-line pb-2 text-xs text-faint">
              {patient.clinicName} · {fromDoctor?.name ?? "Profissional"}{fromDoctor?.registration ? ` (${fromDoctor.registration})` : ""} · {dtime(ref.createdAt)}
            </div>
            <dl className="mt-3 space-y-2 text-sm">
              <div className="flex justify-between gap-2">
                <dt className="text-faint">Destino</dt>
                <dd className="text-right text-ink">{destino}</dd>
              </div>
              {ref.specialty ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-faint">Especialidade</dt>
                  <dd className="text-right text-ink">{ref.specialty}</dd>
                </div>
              ) : null}
              <div>
                <dt className="text-faint">Motivo</dt>
                <dd className="mt-0.5 whitespace-pre-wrap text-ink">{ref.reason}</dd>
              </div>
              {ref.sharedContext ? (
                <div>
                  <dt className="text-faint">Contexto clínico compartilhado</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap text-ink">{ref.sharedContext}</dd>
                </div>
              ) : null}
              {ref.type === "internal" ? (
                <div>
                  <dt className="text-faint">Escopo do acesso</dt>
                  <dd className="mt-0.5 text-ink">{ref.scope || "Este encaminhamento"}</dd>
                </div>
              ) : null}
            </dl>
            {ref.status === "declined" || ref.status === "returned" ? (
              <div className="mt-3 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-xs text-danger">
                {ref.status === "declined" ? "Recusado" : "Devolvido"} pelo profissional de destino
                {ref.declineReason ? `: ${ref.declineReason}` : "."}
              </div>
            ) : null}
            {ref.status === "cancelled" ? (
              <div className="mt-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-muted">
                Encaminhamento cancelado por quem encaminhou.
                {ref.type === "internal" ? " O acesso escopado do profissional de destino foi retirado." : ""}
              </div>
            ) : null}
            {ref.completedAt ? (
              <div className="mt-3 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-xs text-success">
                Concluído em {dtime(ref.completedAt)}.
              </div>
            ) : null}
          </div>

          {/* Interno: concessão de acesso escopado e auditado. */}
          {ref.type === "internal" ? (
            <div className="card card-pad">
              <h3 className="text-sm font-semibold text-ink">Acesso concedido</h3>
              <p className="mt-1 text-xs text-muted">
                Este encaminhamento concede a {destino} acesso escopado e auditado ao registro deste paciente
                {ref.scope ? ` (${ref.scope})` : " para o encaminhamento"} — não abre o prontuário inteiro a todos. Toda abertura é registrada na trilha de auditoria.
              </p>
            </div>
          ) : (
            /* Externo: consentimento + liberação do documento (como a receita). */
            <div className="card card-pad space-y-3">
              <h3 className="text-sm font-semibold text-ink">Enviar ao destino externo</h3>
              {ref.consentConfirmed ? (
                <p className="text-xs text-success">Consentimento confirmado. O documento pode ser impresso ou enviado.</p>
              ) : patient.consentStatus !== "granted" ? (
                <p className="text-xs text-warn">
                  Compartilhar com um serviço externo requer consentimento do paciente (LGPD). Estado atual: {patient.consentStatus === "withdrawn" ? "retirado" : "desconhecido"}.
                </p>
              ) : (
                <p className="text-xs text-muted">O paciente consentiu. Confirme para liberar o documento.</p>
              )}
              {isReferrer && !ref.consentConfirmed ? <SendExternalForm referralId={ref.id} /> : null}
            </div>
          )}

          {/* Ações do profissional de destino (interno). */}
          {isTarget ? (
            <div className="card card-pad space-y-3">
              <h3 className="text-sm font-semibold text-ink">Sua resposta</h3>
              {ref.status === "sent" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <form action={acceptReferral}>
                    <input type="hidden" name="referralId" value={ref.id} />
                    <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Aceitando...">Aceitar encaminhamento</SubmitButton>
                  </form>
                  <DeclineReferralForm referralId={ref.id} />
                </div>
              ) : ref.status === "accepted" ? (
                <div className="flex flex-wrap items-center gap-2">
                  <form action={completeReferral}>
                    <input type="hidden" name="referralId" value={ref.id} />
                    <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Concluindo...">Marcar como concluído</SubmitButton>
                  </form>
                  <DeclineReferralForm referralId={ref.id} />
                </div>
              ) : (
                <p className="text-xs text-muted">Nenhuma ação pendente neste encaminhamento.</p>
              )}
            </div>
          ) : null}

          {/* Concluir o encaminhamento externo (quem encaminhou). */}
          {ref.type === "external" && isReferrer && ref.status === "sent" ? (
            <form action={completeReferral} className="card card-pad">
              <input type="hidden" name="referralId" value={ref.id} />
              <h3 className="text-sm font-semibold text-ink">Acompanhamento</h3>
              <p className="mt-1 mb-2 text-xs text-muted">Confirme quando o paciente tiver retornado do serviço externo.</p>
              <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Concluindo...">Marcar como concluído</SubmitButton>
            </form>
          ) : null}
        </div>

        {/* Trilho lateral: quem encaminhou e linha do tempo. */}
        <div className="stagger-cards space-y-4">
          <div className="card card-pad">
            <h2 className="text-sm font-semibold text-ink">Encaminhado por</h2>
            <p className="mt-2 text-sm text-ink">{fromDoctor?.name ?? "—"}</p>
            {fromDoctor?.specialty ? <p className="text-xs text-faint">{fromDoctor.specialty}</p> : null}
          </div>
          <div className="card card-pad">
            <h2 className="text-sm font-semibold text-ink">Situação</h2>
            <dl className="mt-2 space-y-1.5 text-sm">
              <div className="flex justify-between gap-2">
                <dt className="text-faint">Estado</dt>
                <dd><span className={`badge ${referralStatusBadge(ref.status)}`}>{referralStatusLabel(ref.status)}</span></dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-faint">Criado</dt>
                <dd className="text-ink">{ref.createdAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}</dd>
              </div>
              {ref.respondedAt ? (
                <div className="flex justify-between gap-2">
                  <dt className="text-faint">Respondido</dt>
                  <dd className="text-ink">{ref.respondedAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}</dd>
                </div>
              ) : null}
            </dl>
          </div>
        </div>
      </div>
    </div>
  );
}
