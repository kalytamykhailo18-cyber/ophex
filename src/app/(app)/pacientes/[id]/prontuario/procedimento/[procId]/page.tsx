import Link from "next/link";
import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, procedures, procedureMaterials, stockItems, services, payments, users } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { brl } from "@/lib/format";
import {
  removeProcedureMaterial,
  sendProcedureInstructions,
  generateProcedureCharge,
} from "@/lib/actions/procedures";
import SafetyHeader from "@/components/pacientes/SafetyHeader";
import { MaterialForm, ConsentForm, InstructionsForm } from "@/components/pacientes/ProcedureForms";
import { PrintButton } from "@/components/pacientes/RxForms";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconX } from "@/components/icons";

export const metadata = { title: "Procedimento" };

const dtime = (d: Date) =>
  d.toLocaleString("pt-BR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

const chargeLabel: Record<string, string> = { pending: "Pendente", paid: "Paga", canceled: "Cancelada", refunded: "Estornada" };

export default async function ProcedurePage({ params }: { params: Promise<{ id: string; procId: string }> }) {
  const { id, procId } = await params;
  const user = await requireUser();
  await requireCap(user, "patients.view");

  // Procedimento é registro clínico: só o perfil clínico/gestão lê (spec 8.5/8.1).
  const canViewClinical = user.role === "doctor" || user.role === "admin" || user.role === "owner";
  if (!canViewClinical) notFound();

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

  const prRows = await db
    .select()
    .from(procedures)
    .where(and(eq(procedures.id, procId), tenantFilter(user, procedures.companyId, procedures.clinicId)))
    .limit(1);
  const proc = prRows[0];
  if (!proc || proc.patientId !== id) notFound();

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "procedure.open", targetType: "patient", targetId: id, targetLabel: patient.name, detail: `Abriu um procedimento (${proc.name})` },
  );

  const [materials, performerRow, serviceRow, chargeRow, stockRows] = await Promise.all([
    db.select().from(procedureMaterials).where(eq(procedureMaterials.procedureId, proc.id)).orderBy(procedureMaterials.createdAt),
    proc.performedBy ? db.select({ name: users.name }).from(users).where(eq(users.id, proc.performedBy)).limit(1) : Promise.resolve([] as { name: string }[]),
    proc.serviceId ? db.select({ name: services.name, priceCents: services.priceCents }).from(services).where(eq(services.id, proc.serviceId)).limit(1) : Promise.resolve([] as { name: string; priceCents: number }[]),
    proc.chargeId ? db.select({ id: payments.id, status: payments.status, amountCents: payments.amountCents }).from(payments).where(eq(payments.id, proc.chargeId)).limit(1) : Promise.resolve([] as { id: string; status: string; amountCents: number }[]),
    db
      .select({ id: stockItems.id, name: stockItems.name, unit: stockItems.unit, quantity: stockItems.quantity })
      .from(stockItems)
      .where(tenantFilter(user, stockItems.companyId, stockItems.clinicId))
      .orderBy(stockItems.name),
  ]);

  const isAuthor = user.role === "doctor" && proc.performedBy === user.id;
  const performerName = performerRow[0]?.name ?? "Profissional";
  const serviceName = serviceRow[0]?.name ?? null;
  const chargeableCents = serviceRow[0]?.priceCents ?? 0;
  const canCharge = chargeableCents > 0;
  const charge = chargeRow[0] ?? null;
  const hasShortfall = materials.some((m) => m.shortfall);

  const backLink = (
    <BackButton fallbackHref={`/pacientes/${id}/prontuario`} label="Voltar ao prontuário" className="link inline-flex items-center gap-1 text-sm font-medium" />
  );

  return (
    <div className="stagger">
      {backLink}
      <div className="mt-3">
        <SafetyHeader patient={patient} right={<span className="badge badge-muted">{proc.name}</span>} />
      </div>

      {proc.requiresConsent && !proc.consentAttached ? (
        <div className="anim-field mb-4 rounded-xl border border-warn/30 bg-warn-50 px-4 py-2.5 text-sm text-warn">
          Procedimento exige termo de consentimento — ainda não anexado. Registre o termo abaixo.
        </div>
      ) : null}
      {hasShortfall ? (
        <div className="anim-field mb-4 rounded-xl border border-warn/30 bg-warn-50 px-4 py-2.5 text-sm text-warn">
          Houve consumo de material acima do estoque disponível. Sinalizado para a gestão repor e conferir.
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-4">
          {/* Documento do procedimento */}
          <div className="card card-pad">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title">Procedimento realizado</h2>
              <PrintButton />
            </div>
            <div className="mt-2 border-b border-line pb-2 text-xs text-faint">
              {patient.clinicName} · {performerName} · {dtime(proc.performedAt)}
            </div>
            <dl className="mt-3 space-y-1.5 text-sm">
              <div className="flex justify-between gap-2"><dt className="text-faint">Procedimento</dt><dd className="text-ink">{proc.name}</dd></div>
              {serviceName ? <div className="flex justify-between gap-2"><dt className="text-faint">Catálogo</dt><dd className="text-ink">{serviceName}</dd></div> : null}
              <div className="flex justify-between gap-2"><dt className="text-faint">Realizado por</dt><dd className="text-ink">{performerName}</dd></div>
            </dl>
            {proc.encounterId ? (
              <Link href={`/pacientes/${id}/prontuario/atendimento/${proc.encounterId}`} className="mt-2 inline-block link text-xs">Ver atendimento de origem</Link>
            ) : null}
          </div>

          {/* Materiais consumidos */}
          <div className="card card-pad space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">Materiais consumidos</h3>
              {isAuthor ? <MaterialForm procedureId={proc.id} stock={stockRows} /> : null}
            </div>
            {materials.length === 0 ? (
              <p className="text-sm text-muted">Nenhum material lançado.</p>
            ) : (
              <ul className="space-y-1.5">
                {materials.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-ink">
                      {m.name} <span className="text-faint">x{m.quantity}</span>
                      {m.shortfall ? <span className="ml-1 text-[11px] text-warn">estoque insuficiente</span> : null}
                      {m.stockItemId ? null : <span className="ml-1 text-[11px] text-faint">(fora do estoque)</span>}
                    </span>
                    {isAuthor ? (
                      <form action={removeProcedureMaterial}><input type="hidden" name="materialId" value={m.id} /><SubmitButton className="btn btn-sm btn-ghost" pendingLabel="" title="Remover" aria-label="Remover material"><IconX className="h-4 w-4" /></SubmitButton></form>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Consentimento */}
          <div className="card card-pad space-y-3">
            <h3 className="text-sm font-semibold text-ink">Termo de consentimento</h3>
            <p className="text-sm">
              {proc.consentAttached ? (
                <span className="text-success">Anexado{proc.consentNote ? ` — ${proc.consentNote}` : ""}.</span>
              ) : proc.requiresConsent ? (
                <span className="text-warn">Pendente (procedimento exige consentimento).</span>
              ) : (
                <span className="text-muted">Não exigido para este procedimento.</span>
              )}
            </p>
            {isAuthor && !proc.consentAttached ? <ConsentForm procedureId={proc.id} note={proc.consentNote ?? ""} /> : null}
          </div>

          {/* Instruções pré/pós */}
          <div className="card card-pad space-y-3">
            <h3 className="text-sm font-semibold text-ink">Instruções ao paciente</h3>
            {isAuthor ? (
              <InstructionsForm procedureId={proc.id} instructions={proc.instructions ?? ""} />
            ) : proc.instructions ? (
              <p className="whitespace-pre-wrap text-sm text-ink">{proc.instructions}</p>
            ) : (
              <p className="text-sm text-muted">Nenhuma instrução registrada.</p>
            )}
            {isAuthor ? (
              <form action={sendProcedureInstructions} className="border-t border-line pt-3">
                <input type="hidden" name="id" value={proc.id} />
                <SubmitButton className={`btn btn-sm ${proc.instructionsSentAt ? "btn-ghost" : "btn-outline"}`} pendingLabel="Enviando...">{proc.instructionsSentAt ? "Reenviar instruções ao paciente" : "Enviar instruções ao paciente"}</SubmitButton>
              </form>
            ) : null}
            {proc.instructionsSentAt ? <p className="text-xs text-success">Instruções enviadas · {dtime(proc.instructionsSentAt)}</p> : null}
            {proc.instructionsSentResult && !proc.instructionsSentAt ? <p className="text-xs text-warn">{proc.instructionsSentResult}</p> : null}
          </div>
        </div>

        {/* Trilho: situação e cobrança */}
        <div className="stagger-cards space-y-4">
          <div className="card card-pad">
            <h2 className="text-sm font-semibold text-ink">Situação</h2>
            <dl className="mt-2 space-y-1.5 text-sm">
              <div className="flex justify-between gap-2"><dt className="text-faint">Consentimento</dt><dd className="text-ink">{proc.consentAttached ? "Anexado" : proc.requiresConsent ? "Pendente" : "Não exigido"}</dd></div>
              <div className="flex justify-between gap-2"><dt className="text-faint">Materiais</dt><dd className="text-ink">{materials.length}</dd></div>
            </dl>
          </div>

          <div className="card card-pad space-y-2">
            <h2 className="text-sm font-semibold text-ink">Cobrança</h2>
            {charge ? (
              <div className="text-sm">
                <p className="text-ink">{brl(charge.amountCents)} · <span className="text-muted">{chargeLabel[charge.status] ?? charge.status}</span></p>
                <Link href="/financeiro" className="mt-1 inline-block link text-xs">Abrir no financeiro</Link>
              </div>
            ) : (
              <>
                <p className="text-xs text-muted">Nenhuma cobrança vinculada. O procedimento fica registrado independentemente do pagamento.</p>
                {isAuthor ? (
                  canCharge ? (
                    <form action={generateProcedureCharge}>
                      <input type="hidden" name="id" value={proc.id} />
                      <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Gerando..." data-generate-charge="yes">
                        Gerar cobrança ({brl(chargeableCents)})
                      </SubmitButton>
                    </form>
                  ) : (
                    <p className="text-xs text-warn" data-no-price="yes">
                      {serviceName
                        ? "O serviço do catálogo está sem preço particular definido, então não há valor para cobrar automaticamente."
                        : "Procedimento sem serviço do catálogo vinculado, então não há valor para cobrar automaticamente."}{" "}
                      Defina o preço em Serviços ou lance a cobrança manualmente no financeiro.
                    </p>
                  )
                ) : null}
              </>
            )}
          </div>

          <div className="card card-pad text-xs text-muted">
            O upload do arquivo do termo, a baixa integrada ao inventário completo e a notificação automática das instruções entram com os módulos de arquivos, estoque (14.11) e notificações. Aqui o registro, a baixa de saldo e a trilha já ficam auditados.
          </div>
        </div>
      </div>
    </div>
  );
}
