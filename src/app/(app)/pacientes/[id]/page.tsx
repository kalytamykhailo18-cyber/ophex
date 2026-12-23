import Link from "next/link";
import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, asc, count, desc, eq, isNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, appointments, encounters, payments, waConversations } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { waLink } from "@/lib/whatsapp";
import { apptStatusLabel, apptStatusBadge } from "@/lib/stages";
import { getDefaultPipeline, listStages, stageLabelMap } from "@/lib/pipelines-server";
import { colorBadge } from "@/lib/pipelines";
import { setPatientStage, archivePatient, restorePatient } from "@/lib/actions/patients";
import { SubmitButton } from "@/components/ui/SubmitButton";
import MergePanel from "@/components/MergePanel";
import TagEditor from "@/components/pacientes/TagEditor";
import RecentPatientTracker from "@/components/pacientes/RecentPatientTracker";
import { listTags, tagsForPatient } from "@/lib/tags";
import { formatPhone, brl } from "@/lib/format";
import EncounterForm from "@/components/EncounterForm";
import AiConsult from "@/components/AiConsult";
import ContactTimeline from "@/components/ContactTimeline";
import Tabs from "@/components/Tabs";
import PatientDetailsForm from "@/components/PatientDetailsForm";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { setPatientCustomValues } from "@/lib/actions/custom-fields";
import { listInsurers, listPlans } from "@/lib/insurers-server";
import { setPatientInsurance } from "@/lib/actions/insurers";
import CustomFieldsCard from "@/components/CustomFieldsCard";
import { buildTimeline } from "@/lib/timeline";
import { IconChevron, IconPhone, IconActivity, IconCalendar, IconMessage, IconHeart, IconLock } from "@/components/icons";

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}
function ageFrom(birth: string | null): number | null {
  if (!birth) return null;
  const b = new Date(birth);
  if (Number.isNaN(b.getTime())) return null;
  const now = new Date();
  let age = now.getFullYear() - b.getFullYear();
  const m = now.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < b.getDate())) age--;
  return age >= 0 && age < 150 ? age : null;
}

// Teto da lista de cobranças no 360 do paciente (as mais recentes). Os totais
// (em aberto/pago) são somados em SQL, então não dependem deste teto.
const PAY_LIMIT = 50;

export default async function PatientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ cfErr?: string }> }) {
  const { id } = await params;
  const { cfErr } = await searchParams;
  const user = await requireUser();
  await requireCap(user, "patients.view");

  const rows = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      email: patients.email,
      document: patients.document,
      birthDate: patients.birthDate,
      allergies: patients.allergies,
      notes: patients.notes,
      stage: patients.stage,
      pipelineId: patients.pipelineId,
      source: patients.source,
      lossReason: patients.lossReason,
      payerType: patients.payerType,
      insuranceName: patients.insuranceName,
      insurerId: patients.insurerId,
      insurancePlanId: patients.insurancePlanId,
      insuranceCardNumber: patients.insuranceCardNumber,
      insuranceCardValidThru: patients.insuranceCardValidThru,
      insuranceHolderName: patients.insuranceHolderName,
      responsibleName: patients.responsibleName,
      responsiblePhone: patients.responsiblePhone,
      consentStatus: patients.consentStatus,
      lgpdStatus: patients.lgpdStatus,
      anonymizedAt: patients.anonymizedAt,
      archivedAt: patients.archivedAt,
      createdAt: patients.createdAt,
      customValues: patients.customValues,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);

  const patient = rows[0];
  if (!patient) notFound();

  // Etapas do funil do contato (ou padrão) para o seletor e o rótulo (§14.4).
  const def = await getDefaultPipeline(user);
  const stagePipelineId = patient.pipelineId ?? def?.id ?? null;
  const stageDefs = stagePipelineId ? await listStages(user, stagePipelineId, { activeOnly: true }) : [];
  const [patientTagList, tagCatalog] = await Promise.all([tagsForPatient(user, patient.id), listTags(user)]);
  const stageLabels = await stageLabelMap(user);
  const currentStage = stageLabels.get(patient.stage);

  const [appts, recs, pays] = await Promise.all([
    db
      .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status, reason: appointments.reason })
      .from(appointments)
      .where(and(eq(appointments.patientId, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
      .orderBy(desc(appointments.startsAt)),
    db
      .select({ id: encounters.id, happenedAt: encounters.happenedAt, complaint: encounters.complaint, notes: encounters.notes, diagnosis: encounters.diagnosis })
      .from(encounters)
      .where(and(eq(encounters.patientId, id), tenantFilter(user, encounters.companyId, encounters.clinicId)))
      .orderBy(desc(encounters.happenedAt)),
    db
      .select({
        id: payments.id,
        description: payments.description,
        amountCents: payments.amountCents,
        status: payments.status,
        dueDate: payments.dueDate,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .where(and(eq(payments.patientId, id), tenantFilter(user, payments.companyId, payments.clinicId)))
      .orderBy(desc(payments.createdAt))
      .limit(PAY_LIMIT),
  ]);

  // Totais em SQL (não dependem da lista paginada acima) + total p/ dica de teto.
  const [payAgg] = await db
    .select({
      open: sql<number>`coalesce(sum(${payments.amountCents}) filter (where ${payments.status} = 'pending'), 0)::int`,
      paid: sql<number>`coalesce(sum(${payments.amountCents}) filter (where ${payments.status} = 'paid'), 0)::int`,
      total: count(),
    })
    .from(payments)
    .where(and(eq(payments.patientId, id), tenantFilter(user, payments.companyId, payments.clinicId)));
  const payTotal = payAgg?.total ?? 0;

  const timeline = await buildTimeline(user, id);

  // Per-tab RBAC (spec 5.3): inbox and financial by capability; clinical by role.
  const showConversations = hasCap(user.capabilities, "inbox.view");
  const showFinancial = hasCap(user.capabilities, "finance.view");
  const canWriteRecord = user.role === "doctor" || user.role === "admin" || user.role === "owner";
  const canViewClinical = canWriteRecord;
  const canEditDetails = user.role !== "doctor";
  const isManagement = user.role === "owner" || user.role === "admin" || user.role === "manager";
  // Campos personalizados a exibir no 360 (spec 14.4).
  const customFieldDefs = await listFieldDefs(user, { activeOnly: true, for360: true });
  // Convênios ativos da empresa, para o cartão de convênio do paciente (Fase 7 §2.1).
  const [insurerOpts, planOpts] = await Promise.all([listInsurers(user, { activeOnly: true }), listPlans(user, { activeOnly: true })]);

  // Candidatos para mesclar: outros contatos ativos no escopo do usuário.
  const mergeCandidates = isManagement
    ? (
        await db
          .select({ id: patients.id, name: patients.name })
          .from(patients)
          .where(and(ne(patients.id, id), isNull(patients.archivedAt), tenantFilter(user, patients.companyId, patients.clinicId)))
          .orderBy(asc(patients.name))
      ).slice(0, 200)
    : [];

  const convs = showConversations
    ? await db
        .select({ id: waConversations.id, contactName: waConversations.contactName, phone: waConversations.phone, platform: waConversations.platform, externalId: waConversations.externalId, lastMessageAt: waConversations.lastMessageAt })
        .from(waConversations)
        .where(and(eq(waConversations.patientId, id), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
        .orderBy(desc(waConversations.lastMessageAt))
    : [];

  const wa = waLink(patient.phone, `Olá ${patient.name.split(" ")[0]}, aqui é da ${patient.clinicName}.`);

  // Resumo do paciente
  const age = ageFrom(patient.birthDate);
  const allergyList = (patient.allergies ?? "")
    .split(/[,;\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
  const now = new Date();
  const upcoming = [...appts].reverse().find((a) => a.startsAt > now && (a.status === "scheduled" || a.status === "confirmed"));
  const lastVisit = appts.find((a) => a.startsAt <= now && a.status === "done");
  const openCents = payAgg?.open ?? 0;
  const paidCents = payAgg?.paid ?? 0;
  const shortDate = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });

  const payBadge: Record<string, string> = { pending: "badge-warn", paid: "badge-success", canceled: "badge-danger" };
  const payLabel: Record<string, string> = { pending: "Pendente", paid: "Pago", canceled: "Cancelado" };

  // Assemble the Contact 360 tabs, each added only if the viewer is permitted.
  const tabs: { id: string; label: string }[] = [];
  const panels: React.ReactNode[] = [];

  tabs.push({ id: "overview", label: "Visão geral" });
  panels.push(
    <ContactTimeline key="overview" patientId={patient.id} items={timeline.items} categories={timeline.categories} />,
  );

  tabs.push({ id: "details", label: "Dados" });
  panels.push(
    <div key="details" className="space-y-4">
      <PatientDetailsForm
        canEdit={canEditDetails}
        patient={{
          id: patient.id,
          name: patient.name,
          phone: patient.phone,
          email: patient.email,
          document: patient.document,
          birthDate: patient.birthDate,
          payerType: patient.payerType,
          insuranceName: patient.insuranceName,
          responsibleName: patient.responsibleName,
          responsiblePhone: patient.responsiblePhone,
          consentStatus: patient.consentStatus,
        }}
      />

      {customFieldDefs.length > 0 ? (
        <CustomFieldsCard defs={customFieldDefs} values={patient.customValues ?? {}} canEdit={canEditDetails} action={setPatientCustomValues} hidden={{ name: "patientId", value: patient.id }} err={cfErr} />
      ) : null}

      {/* Convênio (Fase 7 §2.1): operadora, plano e carteirinha do paciente. */}
      <div className="card card-pad space-y-4" data-insurance-card>
        <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Convênio</div>
        {canEditDetails ? (
          <form action={setPatientInsurance} className="space-y-3" data-insurance-form>
            <input type="hidden" name="patientId" value={patient.id} />
            <label className="block text-xs">Tipo de pagador
              <select name="payerType" defaultValue={patient.payerType} className="select select-sm w-full" data-payer-type>
                <option value="private">Particular</option>
                <option value="insurance">Convênio</option>
              </select>
            </label>
            <label className="block text-xs">Plano
              <select name="insurancePlanId" defaultValue={patient.insurancePlanId ?? ""} className="select select-sm w-full" data-insurance-plan>
                <option value="">Sem plano específico</option>
                {planOpts.map((pl) => {
                  const ins = insurerOpts.find((i) => i.id === pl.insurerId);
                  return <option key={pl.id} value={pl.id}>{(ins?.name ?? "") + " — " + pl.name}</option>;
                })}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs">Carteirinha
                <input name="cardNumber" defaultValue={patient.insuranceCardNumber ?? ""} maxLength={60} className="input input-sm w-full" data-insurance-card-number />
              </label>
              <label className="block text-xs">Validade
                <input name="cardValidThru" defaultValue={patient.insuranceCardValidThru ?? ""} maxLength={20} placeholder="MM/AAAA" className="input input-sm w-full" />
              </label>
            </div>
            <label className="block text-xs">Titular (se diferente do paciente)
              <input name="holderName" defaultValue={patient.insuranceHolderName ?? ""} maxLength={120} className="input input-sm w-full" />
            </label>
            {insurerOpts.length === 0 ? <p className="text-[11px] text-faint">Nenhuma operadora cadastrada. Cadastre em Configurações › Convênios.</p> : null}
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar convênio</SubmitButton>
          </form>
        ) : (
          <div className="text-sm text-muted" data-insurance-readonly>
            {patient.payerType === "insurance"
              ? `Convênio${patient.insuranceName ? `: ${patient.insuranceName}` : ""}${patient.insuranceCardNumber ? ` · carteirinha ${patient.insuranceCardNumber}` : ""}`
              : "Particular"}
          </div>
        )}
      </div>

      {/* Pacotes de sessões (Fase 7 §4.2): pacotes contratados e saldo. */}
      <Link href={`/pacientes/${patient.id}/pacotes`} className="card card-pad flex items-center justify-between gap-3 hover:border-brand-100" data-packages-link>
        <div>
          <div className="text-sm font-semibold text-ink">Pacotes de sessões</div>
          <p className="text-xs text-muted">Sessões contratadas e usadas (ex.: fisioterapia): acompanhe o saldo.</p>
        </div>
        <IconChevron className="h-5 w-5 text-faint" />
      </Link>

      {canEditDetails ? (
        <div className="card card-pad space-y-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Gerenciar contato</div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium text-ink">{patient.archivedAt ? "Contato arquivado" : "Arquivar contato"}</div>
              <p className="text-xs text-muted">Arquivar esconde o contato das listas ativas, mas mantém todo o histórico.</p>
            </div>
            {patient.archivedAt ? (
              <form action={restorePatient}>
                <input type="hidden" name="id" value={patient.id} />
                <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Restaurando...">Restaurar</SubmitButton>
              </form>
            ) : (
              <form action={archivePatient}>
                <input type="hidden" name="id" value={patient.id} />
                <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Arquivando...">Arquivar</SubmitButton>
              </form>
            )}
          </div>

          {isManagement ? (
            <div className="border-t border-line pt-4">
              <MergePanel survivorId={patient.id} survivorName={patient.name} candidates={mergeCandidates} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>,
  );

  if (showConversations) {
    tabs.push({ id: "conversations", label: "Conversas" });
    panels.push(
      <div key="conversations">
        {convs.length === 0 ? (
          <div className="empty">
            <IconMessage className="mb-2 h-6 w-6 text-faint" />
            <p className="text-sm font-medium text-ink">Nenhuma conversa vinculada</p>
            <p className="text-xs text-muted">As conversas deste contato no inbox aparecem aqui.</p>
          </div>
        ) : (
          <ul className="space-y-2">
            {convs.map((c) => (
              <li key={c.id}>
                <Link href={`/mensagens?c=${c.id}`} data-conv-platform={c.platform} className="card card-pad flex items-center justify-between gap-3 hover:border-brand-100">
                  <div className="flex items-center gap-3">
                    <span className="avatar">{initials(c.contactName)}</span>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-ink">{c.contactName}</span>
                        <span className="badge badge-muted text-[9px]">{c.platform === "instagram" ? "Instagram" : c.platform === "email" ? "E-mail" : "WhatsApp"}</span>
                      </div>
                      <div className="text-xs text-faint">{c.platform === "instagram" ? "Instagram Direct" : c.platform === "email" ? c.externalId : formatPhone(c.phone)}</div>
                    </div>
                  </div>
                  <span className="text-[11px] text-faint">{c.lastMessageAt.toLocaleDateString("pt-BR")}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>,
    );
  }

  tabs.push({ id: "appointments", label: "Consultas" });
  panels.push(
    <div key="appointments">
      {appts.length === 0 ? (
        <div className="empty">
          <IconCalendar className="mb-2 h-6 w-6 text-faint" />
          <p className="text-sm font-medium text-ink">Nenhuma consulta</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {appts.map((a) => (
            <li key={a.id} className="card card-pad flex items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-ink">
                  {a.startsAt.toLocaleDateString("pt-BR")} · {a.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                </div>
                {a.reason ? <div className="mt-0.5 text-xs text-muted">{a.reason}</div> : null}
              </div>
              <span className={`badge ${apptStatusBadge[a.status]}`}>{apptStatusLabel[a.status]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>,
  );

  if (showFinancial) {
    tabs.push({ id: "financial", label: "Financeiro" });
    panels.push(
      <div key="financial">
        <div className="mb-3 grid grid-cols-2 gap-3" data-fin-summary>
          <div className="card card-pad">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Em aberto</div>
            <div className={`mt-1 text-sm font-semibold ${openCents > 0 ? "text-warn" : "text-ink"}`} data-fin-open>{brl(openCents)}</div>
          </div>
          <div className="card card-pad">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Total pago</div>
            <div className="mt-1 text-sm font-semibold text-success" data-fin-paid>{brl(paidCents)}</div>
          </div>
        </div>
        {pays.length === 0 ? (
          <div className="empty">
            <p className="text-sm font-medium text-ink">Nenhuma cobrança</p>
          </div>
        ) : (
          <ul className="space-y-2" data-pays-list>
            {pays.map((p) => (
              <li key={p.id} className="card card-pad flex items-center justify-between gap-3" data-pay-row>
                <div>
                  <div className="text-sm font-semibold text-ink">{p.description}</div>
                  <div className="text-xs text-faint">
                    {brl(p.amountCents)}
                    {p.dueDate ? ` · vence ${new Date(p.dueDate).toLocaleDateString("pt-BR")}` : ""}
                  </div>
                </div>
                <span className={`badge ${payBadge[p.status]}`}>{payLabel[p.status]}</span>
              </li>
            ))}
            {payTotal > PAY_LIMIT ? (
              <li className="px-1 py-2 text-center text-[11px] text-faint" data-pays-capped>
                Mostrando as {PAY_LIMIT} cobranças mais recentes de {payTotal}. Os totais acima consideram todas.
              </li>
            ) : null}
          </ul>
        )}
      </div>,
    );
  }

  if (canViewClinical) {
    tabs.push({ id: "clinical", label: "Clínico" });
    panels.push(
      <div key="clinical">
        <Link
          href={`/pacientes/${patient.id}/prontuario`}
          className="card card-pad mb-3 flex items-center justify-between gap-3 hover:border-brand-100"
        >
          <div>
            <div className="text-sm font-semibold text-ink">Abrir prontuário completo</div>
            <p className="text-xs text-muted">Cabeçalho de segurança, linha do tempo clínica, problemas e medicações.</p>
          </div>
          <IconChevron className="h-5 w-5 text-faint" />
        </Link>
        {canWriteRecord ? (
          <div className="mb-3 flex flex-wrap gap-2">
            <AiConsult patientId={patient.id} />
            <EncounterForm patientId={patient.id} />
          </div>
        ) : null}
        {recs.length === 0 ? (
          <div className="empty">
            <IconActivity className="mb-2 h-6 w-6 text-faint" />
            <p className="text-sm font-medium text-ink">Nenhum atendimento registrado</p>
          </div>
        ) : (
          <ul className="space-y-3">
            {recs.map((r) => (
              <li key={r.id} className="card card-pad">
                <div className="text-xs font-medium text-faint">
                  {r.happenedAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric" })}
                </div>
                {r.complaint ? <div className="mt-1 text-sm font-semibold text-ink">{r.complaint}</div> : null}
                {r.notes ? <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-muted">{r.notes}</p> : null}
                {r.diagnosis ? <div className="mt-2"><span className="badge badge-muted">{r.diagnosis}</span></div> : null}
              </li>
            ))}
          </ul>
        )}
      </div>,
    );
  }

  return (
    <div>
      <RecentPatientTracker id={patient.id} name={patient.name} />
      <BackButton fallbackHref="/pacientes" label="Pacientes" className="inline-flex items-center gap-1 text-sm font-medium text-muted transition-colors hover:text-brand" />

      {/* Alerta de segurança (alergias) visível a todos os perfis, inclusive o
          balcão, conforme spec 5.3/8.0. */}
      {allergyList.length > 0 ? (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-danger-50 bg-danger-50 px-4 py-2.5 text-danger">
          <IconHeart className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <div className="text-sm font-bold uppercase tracking-wide">Alergias</div>
            <div className="text-sm font-medium">{allergyList.join(" · ")}</div>
          </div>
        </div>
      ) : null}

      {patient.lgpdStatus === "anonymized" ? (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-line bg-surface-2 px-4 py-2.5">
          <IconLock className="mt-0.5 h-5 w-5 shrink-0 text-faint" />
          <div>
            <div className="text-sm font-semibold text-ink">Titular anonimizado (LGPD)</div>
            <div className="text-xs text-muted">
              Os dados pessoais foram removidos a pedido{patient.anonymizedAt ? ` em ${patient.anonymizedAt.toLocaleDateString("pt-BR")}` : ""}. O prontuário e o financeiro foram preservados por retenção legal.
            </div>
          </div>
        </div>
      ) : null}

      {patient.archivedAt ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn-100 bg-warn-50 px-4 py-2.5">
          <span className="text-sm font-medium text-warn">Contato arquivado — oculto das listas ativas.</span>
          {canEditDetails ? (
            <form action={restorePatient}>
              <input type="hidden" name="id" value={patient.id} />
              <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Restaurando...">Restaurar</SubmitButton>
            </form>
          ) : null}
        </div>
      ) : null}

      {/* Header card */}
      <div className="card card-pad mt-3">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="avatar h-14 w-14 text-lg">{initials(patient.name)}</span>
            <div>
              <h1 className="page-title">{patient.name}</h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
                <span className="inline-flex items-center gap-1"><IconActivity className="h-4 w-4 text-faint" /> {patient.clinicName}</span>
                {patient.phone ? <span className="inline-flex items-center gap-1"><IconPhone className="h-4 w-4 text-faint" /> {formatPhone(patient.phone)}</span> : null}
                {patient.birthDate ? (
                  <span className="text-faint">
                    {new Date(patient.birthDate).toLocaleDateString("pt-BR")}{age !== null ? ` (${age} anos)` : ""}
                  </span>
                ) : null}
                {patient.source ? <span className="text-faint">Origem: {patient.source}</span> : null}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className={`badge ${currentStage?.badge ?? colorBadge("slate")}`}>{currentStage?.label ?? patient.stage}</span>
            {wa ? (
              <a href={wa} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa"><IconPhone className="h-4 w-4" /> WhatsApp</a>
            ) : null}
          </div>
        </div>

        <form action={setPatientStage} className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <input type="hidden" name="id" value={patient.id} />
          <label className="text-xs font-medium text-muted">Etapa no funil</label>
          <select name="stage" defaultValue={patient.stage} className="select max-w-[200px] py-2">
            {stageDefs.map((s) => (
              <option key={s.key} value={s.key}>{s.label}</option>
            ))}
            {!stageDefs.some((s) => s.key === patient.stage) && (
              <option value={patient.stage}>{currentStage?.label ?? patient.stage}</option>
            )}
          </select>
          {/* Motivo da perda (§6.2): usado quando a etapa escolhida é do tipo perda.
              Pré-preenche o motivo atual; alimenta o relatório de perdas por motivo. */}
          <input
            name="reason"
            defaultValue={patient.lossReason ?? ""}
            list="loss-reasons"
            maxLength={120}
            placeholder="Motivo (se perda)"
            aria-label="Motivo da perda"
            className="input input-sm max-w-[220px]"
          />
          <datalist id="loss-reasons">
            <option value="Preço" />
            <option value="Sem resposta" />
            <option value="Escolheu concorrente" />
            <option value="Fora da área de atuação" />
            <option value="Desistiu do tratamento" />
          </datalist>
          <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Atualizando...">Atualizar</SubmitButton>
        </form>
        {patient.lossReason && stageDefs.some((s) => s.key === patient.stage && s.kind === "lost") && (
          <p className="mt-1 text-xs text-rose-700" data-current-loss-reason>Motivo da perda: {patient.lossReason}</p>
        )}

        <TagEditor patientId={patient.id} tags={patientTagList} catalog={tagCatalog} />
      </div>

      {/* Resumo rápido. Os totais financeiros só aparecem para quem tem finance.view. */}
      <div className={`mt-4 grid grid-cols-2 gap-3 ${showFinancial ? "sm:grid-cols-4" : "sm:grid-cols-2"}`}>
        <div className="card card-pad">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Próxima consulta</div>
          <div className="mt-1 text-sm font-semibold text-ink">
            {upcoming ? `${shortDate(upcoming.startsAt)} · ${upcoming.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : "—"}
          </div>
        </div>
        <div className="card card-pad">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Último atendimento</div>
          <div className="mt-1 text-sm font-semibold text-ink">{lastVisit ? shortDate(lastVisit.startsAt) : "—"}</div>
        </div>
        {showFinancial ? (
          <>
            <div className="card card-pad">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Em aberto</div>
              <div className={`mt-1 text-sm font-semibold ${openCents > 0 ? "text-warn" : "text-ink"}`}>{brl(openCents)}</div>
            </div>
            <div className="card card-pad">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Total pago</div>
              <div className="mt-1 text-sm font-semibold text-success">{brl(paidCents)}</div>
            </div>
          </>
        ) : null}
      </div>

      {patient.notes ? (
        <div className="card card-pad mt-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Observações</div>
          <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-muted">{patient.notes}</p>
        </div>
      ) : null}

      {/* Contato 360: abas por permissão (spec 5.3) */}
      <div className="mt-6">
        <Tabs tabs={tabs}>{panels}</Tabs>
      </div>
    </div>
  );
}

