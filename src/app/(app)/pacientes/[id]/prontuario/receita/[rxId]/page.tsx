import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  patients,
  clinics,
  prescriptions,
  prescriptionItems,
  prescriptionTemplates,
  medications,
  users,
} from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import {
  removeRxItem,
  applyRxTemplate,
  confirmSignature,
  failSignature,
  sendPrescription,
  reissuePrescription,
} from "@/lib/actions/prescriptions";
import SafetyHeader from "@/components/pacientes/SafetyHeader";
import { RxItemForm, RxSignPanel, SaveTemplateForm, PrintButton } from "@/components/pacientes/RxForms";
import CancelPrescriptionButton from "@/components/pacientes/CancelPrescriptionButton";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconX } from "@/components/icons";

export const metadata = { title: "Receita" };

const dtime = (d: Date) =>
  d.toLocaleString("pt-BR", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

const statusLabel: Record<string, string> = {
  draft: "Rascunho",
  signature_pending: "Assinatura pendente",
  signed: "Assinada",
  signature_failed: "Assinatura falhou",
  canceled: "Cancelada",
};
const statusBadge: Record<string, string> = {
  draft: "badge-warn",
  signature_pending: "badge-warn",
  signed: "badge-success",
  signature_failed: "badge-danger",
  canceled: "badge-muted",
};

function splitList(s: string | null): string[] {
  if (!s) return [];
  return s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);
}

export default async function PrescriptionPage({ params }: { params: Promise<{ id: string; rxId: string }> }) {
  const { id, rxId } = await params;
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

  if (!canViewClinical) {
    return (
      <div>
        {backLink}
        <div className="mt-3"><SafetyHeader patient={patient} /></div>
        <div className="empty">
          <p className="text-sm font-medium text-ink">Receita restrita</p>
          <p className="mt-1 max-w-md text-xs text-muted">As receitas são exclusivas da equipe clínica.</p>
        </div>
      </div>
    );
  }

  const rRows = await db
    .select()
    .from(prescriptions)
    .where(and(eq(prescriptions.id, rxId), tenantFilter(user, prescriptions.companyId, prescriptions.clinicId)))
    .limit(1);
  const rx = rRows[0];
  if (!rx || rx.patientId !== id) notFound();

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    { action: "rx.open", targetType: "patient", targetId: id, targetLabel: patient.name, detail: `Abriu uma receita (${statusLabel[rx.status]})` },
  );

  const isAuthor = user.role === "doctor" && rx.doctorId === user.id;

  const [items, templates, doctorRow, currentMeds] = await Promise.all([
    db.select().from(prescriptionItems).where(eq(prescriptionItems.prescriptionId, rx.id)).orderBy(desc(prescriptionItems.createdAt)),
    isAuthor
      ? db.select({ id: prescriptionTemplates.id, name: prescriptionTemplates.name }).from(prescriptionTemplates).where(eq(prescriptionTemplates.companyId, user.companyId)).orderBy(prescriptionTemplates.name)
      : Promise.resolve([] as { id: string; name: string }[]),
    rx.doctorId ? db.select({ name: users.name, registration: users.registration }).from(users).where(eq(users.id, rx.doctorId)).limit(1) : Promise.resolve([] as { name: string; registration: string | null }[]),
    db.select({ name: medications.name, dose: medications.dose }).from(medications).where(and(eq(medications.patientId, id), eq(medications.status, "current"), tenantFilter(user, medications.companyId, medications.clinicId))),
  ]);

  const doctor = doctorRow[0];
  const allergyList = splitList(patient.allergies);
  const editable = isAuthor && rx.status === "draft";
  // Enviar eletronicamente só é possível quando não é controlada e há consentimento
  // (o servidor bloqueia os dois casos). Sem isso, não oferecemos o botão: evita um
  // envio "bloqueado" que só serve para registrar a tentativa falha (ver INC 202).
  const canSend = !rx.controlled && patient.consentStatus === "granted";

  const itemsTable = (
    <div className="space-y-2">
      {items.length === 0 ? (
        <p className="text-sm text-muted">Nenhum item na receita.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((it) => (
            <li key={it.id} className="flex items-start justify-between gap-2 rounded-lg border border-line px-3 py-2">
              <div>
                <div className="text-sm font-semibold text-ink">
                  {it.name}
                  {it.controlled ? <span className="ml-2 badge badge-danger">Controlado</span> : null}
                </div>
                <div className="text-xs text-muted">
                  {[it.dose, it.route, it.frequency, it.duration, it.quantity].filter(Boolean).join(" · ") || "Sem posologia"}
                </div>
                {it.instructions ? <div className="mt-0.5 text-xs text-faint">{it.instructions}</div> : null}
              </div>
              {editable ? (
                <form action={removeRxItem}>
                  <input type="hidden" name="itemId" value={it.id} />
                  <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="" title="Remover" aria-label="Remover item da receita"><IconX className="h-4 w-4" /></SubmitButton>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );

  return (
    <div className="stagger">
      {backLink}
      <div className="mt-3">
        <SafetyHeader
          patient={patient}
          right={<span className={`badge ${statusBadge[rx.status]}`}>{statusLabel[rx.status]}</span>}
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-4">
          {/* Documento imprimível (spec 8.3). Cabeçalho com quem/quando (marca). */}
          <div className="card card-pad">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title">Receita</h2>
              <div className="flex gap-2">
                {rx.status === "signed" ? <PrintButton /> : null}
              </div>
            </div>
            <div className="mt-2 border-b border-line pb-2 text-xs text-faint">
              {patient.clinicName} · {doctor?.name ?? "Profissional"}{doctor?.registration ? ` (${doctor.registration})` : ""} · {dtime(rx.createdAt)}
            </div>
            <div className="mt-3">{itemsTable}</div>
            {rx.status === "signed" && rx.signatureRef ? (
              <div className="mt-3 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-xs text-success">
                Assinada digitalmente · ref. {rx.signatureRef}{rx.signedAt ? ` · ${dtime(rx.signedAt)}` : ""}
              </div>
            ) : null}
            {rx.overrideReason ? (
              <div className="mt-2 text-[11px] text-warn">Alerta clínico ignorado com justificativa: {rx.overrideReason}</div>
            ) : null}
          </div>

          {/* Edição do rascunho */}
          {editable ? (
            <>
              <div className="card card-pad space-y-3">
                <h3 className="text-sm font-semibold text-ink">Itens</h3>
                <RxItemForm rxId={rx.id} />
                {templates.length > 0 ? (
                  <form action={applyRxTemplate} className="flex items-end gap-2 border-t border-line pt-3">
                    <input type="hidden" name="id" value={rx.id} />
                    <div className="flex-1">
                      <label className="label">Aplicar modelo</label>
                      <select name="templateId" required className="select" defaultValue="">
                        <option value="" disabled>Escolher modelo</option>
                        {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                    </div>
                    <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Aplicando...">Aplicar</SubmitButton>
                  </form>
                ) : null}
                <div className="border-t border-line pt-3"><SaveTemplateForm rxId={rx.id} /></div>
              </div>

              <div className="card card-pad space-y-3">
                <h3 className="text-sm font-semibold text-ink">Assinatura</h3>
                <p className="text-xs text-muted">
                  A assinatura legal é feita pelo provedor externo (Memed/ICP-Brasil) na fase de prescrição. Ao enviar, a receita fica pendente até a confirmação do provedor.
                </p>
                <RxSignPanel rxId={rx.id} />
              </div>
            </>
          ) : null}

          {/* Assinatura pendente (retorno do provedor é simulado aqui) */}
          {isAuthor && rx.status === "signature_pending" ? (
            <div className="card card-pad space-y-3">
              <h3 className="text-sm font-semibold text-ink">Aguardando assinatura do provedor</h3>
              <p className="text-xs text-muted">
                Na integração real, o resultado chega por webhook do Memed/ICP-Brasil. Nesta demonstração, simule o retorno:
              </p>
              <div className="flex gap-2">
                <form action={confirmSignature}><input type="hidden" name="id" value={rx.id} /><SubmitButton className="btn btn-sm btn-primary" pendingLabel="Confirmando...">Simular assinatura concluída</SubmitButton></form>
                <form action={failSignature}><input type="hidden" name="id" value={rx.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Processando...">Simular falha</SubmitButton></form>
              </div>
            </div>
          ) : null}

          {/* Assinatura falhou: retry */}
          {isAuthor && rx.status === "signature_failed" ? (
            <div className="card card-pad space-y-3">
              <div className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{rx.signatureError ?? "A assinatura falhou."}</div>
              <RxSignPanel rxId={rx.id} />
            </div>
          ) : null}

          {/* Assinada: enviar ao paciente + reemitir */}
          {rx.status === "signed" ? (
            <div className="card card-pad space-y-3">
              <h3 className="text-sm font-semibold text-ink">Enviar ao paciente</h3>
              {rx.controlled ? (
                <p className="text-xs text-warn">Receita controlada: não é enviada por meio eletrônico; entregue impressa.</p>
              ) : patient.consentStatus !== "granted" ? (
                <p className="text-xs text-warn">Envio ao paciente requer consentimento registrado (LGPD). Estado atual: {patient.consentStatus === "withdrawn" ? "retirado" : "desconhecido"}.</p>
              ) : (
                <p className="text-xs text-muted">O paciente consentiu. Registre a entrega pelo canal usado.</p>
              )}
              {isAuthor && canSend ? (
                <form action={sendPrescription} className="flex items-end gap-2" data-send-rx="yes">
                  <input type="hidden" name="id" value={rx.id} />
                  <div>
                    <label className="label">Canal</label>
                    <select name="channel" className="select w-auto"><option value="whatsapp">WhatsApp</option><option value="email">E-mail</option></select>
                  </div>
                  <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Registrando...">Registrar entrega</SubmitButton>
                </form>
              ) : null}
              {rx.sentAt ? (
                <div className={`text-xs ${rx.sentResult === "entregue" ? "text-success" : "text-warn"}`}>
                  Entrega registrada ({rx.sentChannel}) · {rx.sentResult} · {dtime(rx.sentAt)}
                </div>
              ) : null}
              {isAuthor ? (
                <form action={reissuePrescription} className="border-t border-line pt-3">
                  <input type="hidden" name="id" value={rx.id} />
                  <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Reemitindo...">Reemitir / renovar</SubmitButton>
                </form>
              ) : null}
            </div>
          ) : null}

          {rx.status === "canceled" ? (
            <div className="card card-pad">
              <div className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-muted">
                Receita cancelada{rx.canceledReason ? `: ${rx.canceledReason}` : ""}. O registro é mantido.
              </div>
              {isAuthor ? (
                <form action={reissuePrescription} className="mt-3"><input type="hidden" name="id" value={rx.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Reemitindo...">Reemitir a partir desta</SubmitButton></form>
              ) : null}
            </div>
          ) : null}

          {/* Cancelar (enquanto não cancelada) */}
          {isAuthor && rx.status !== "canceled" ? (
            <CancelPrescriptionButton prescriptionId={rx.id} />
          ) : null}
        </div>

        {/* Trilho de segurança para prescrever */}
        <div className="stagger-cards space-y-4">
          <div className="card card-pad">
            <h2 className="text-sm font-semibold text-ink">Alergias</h2>
            {allergyList.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhuma alergia registrada.</p>
            ) : (
              <ul className="mt-2 flex flex-wrap gap-1">
                {allergyList.map((a) => <li key={a} className="badge badge-danger">{a}</li>)}
              </ul>
            )}
          </div>
          <div className="card card-pad">
            <h2 className="text-sm font-semibold text-ink">Medicações em uso</h2>
            {currentMeds.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhuma.</p>
            ) : (
              <ul className="mt-2 space-y-1 text-sm text-ink">
                {currentMeds.map((m, i) => <li key={i}>{m.name}{m.dose ? <span className="ml-1 text-xs text-faint">{m.dose}</span> : null}</li>)}
              </ul>
            )}
            <p className="mt-2 text-[11px] text-faint">A checagem de alergia e interação roda ao assinar.</p>
          </div>
        </div>
      </div>
    </div>
  );
}
