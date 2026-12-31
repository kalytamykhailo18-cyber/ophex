import Link from "next/link";
import { Suspense } from "react";
import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, users } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { canManageLgpd } from "@/lib/lgpd";
import { waLink } from "@/lib/whatsapp";
import { getDefaultPipeline, listStages, stageLabelMap, listPipelines } from "@/lib/pipelines-server";
import { colorBadge } from "@/lib/pipelines";
import { setPatientStage, setPatientPipeline, setContactOwner, restorePatient } from "@/lib/actions/patients";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ToastForm from "@/components/ui/ToastForm";
import LinkPending from "@/components/ui/LinkPending";
import TagEditor from "@/components/pacientes/TagEditor";
import RecentPatientTracker from "@/components/pacientes/RecentPatientTracker";
import { listTags, tagsForPatient } from "@/lib/tags";
import { formatPhone } from "@/lib/format";
import EncounterForm from "@/components/EncounterForm";
import AiConsult from "@/components/AiConsult";
import Tabs from "@/components/Tabs";
import { SkeletonCard, SkeletonText } from "@/components/Skeleton";
import { SectionBoundary } from "@/components/pacientes/SectionBoundary";
import {
  QuickSummary,
  DuplicatesIndicator,
  OverviewPanel,
  DetailsPanel,
  ConversationsPanel,
  AppointmentsPanel,
  FinancialPanel,
  ClinicalPanel,
} from "@/components/pacientes/sections";
import { IconPhone, IconActivity, IconCalendar, IconHeart, IconLock } from "@/components/icons";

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

// Esqueleto padrão de uma aba enquanto a seção carrega (§134 "loading").
function PanelSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true">
      <SkeletonCard />
      <SkeletonCard />
    </div>
  );
}
// Esqueleto do resumo rápido (4 mini-cards).
function SummarySkeleton() {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-busy="true">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="card card-pad">
          <SkeletonText lines={2} />
        </div>
      ))}
    </div>
  );
}

export const metadata = { title: "Paciente" };

export default async function PatientPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ cfErr?: string; insErr?: string; cfOk?: string; insOk?: string }> }) {
  const { id } = await params;
  const { cfErr, insErr, cfOk, insOk } = await searchParams;
  const user = await requireUser();
  await requireCap(user, "patients.view");

  // Núcleo do contato: uma consulta rápida indexada, suficiente para a casca
  // (cabeçalho, etapa, responsável, etiquetas, avisos). As seções pesadas
  // (linha do tempo, consultas, financeiro, clínico, duplicados) carregam depois,
  // cada uma em seu próprio <Suspense> + fronteira de erro (spec §134).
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
      sourceChannel: patients.sourceChannel,
      sourceCampaign: patients.sourceCampaign,
      ownerId: patients.ownerId,
      lossReason: patients.lossReason,
      payerType: patients.payerType,
      insuranceName: patients.insuranceName,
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
  // Funis ativos do inquilino: se há mais de um (§2 "runs more than one pipeline"),
  // o 360 oferece mover o contato entre eles. Com um só, não mostra o seletor.
  const pipeList = await listPipelines(user);
  const [patientTagList, tagCatalog] = await Promise.all([tagsForPatient(user, patient.id), listTags(user)]);
  const stageLabels = await stageLabelMap(user);
  const currentStage = stageLabels.get(patient.stage);

  // Per-tab RBAC (spec 5.3): inbox and financial by capability; clinical by role.
  const showConversations = hasCap(user.capabilities, "inbox.view");
  const showFinancial = hasCap(user.capabilities, "finance.view");
  const canWriteRecord = user.role === "doctor" || user.role === "admin" || user.role === "owner";
  const canViewClinical = canWriteRecord;
  const canEditDetails = user.role !== "doctor";
  // Contato anonimizado (LGPD): não oferece os formulários que gravam dado pessoal
  // (cadastro/campos personalizados/convênio) — as ações já recusam no servidor, mas
  // exibir um form que só dá erro é uma afordância quebrada. O botão Restaurar segue
  // em canEditDetails (restaurar não reintroduz PII).
  const canEditPersonalData = canEditDetails && patient.lgpdStatus !== "anonymized";
  const isManagement = user.role === "owner" || user.role === "admin" || user.role === "manager";
  const canBook = hasCap(user.capabilities, "agenda.view") && !patient.archivedAt && patient.lgpdStatus !== "anonymized";
  const canAssignOwner = hasCap(user.capabilities, "crm.view");

  // Equipe ativa da empresa para o seletor de responsável (nomes para exibição).
  const staffOpts = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.companyId, user.companyId), eq(users.active, true)))
    .orderBy(asc(users.name));
  const ownerName = patient.ownerId ? staffOpts.find((u) => u.id === patient.ownerId)?.name ?? null : null;

  const wa = waLink(patient.phone, `Olá ${patient.name.split(" ")[0]}, aqui é da ${patient.clinicName}.`);
  const age = ageFrom(patient.birthDate);
  const allergyList = (patient.allergies ?? "")
    .split(/[,;\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

  // Monta as abas (apenas as permitidas); cada painel carrega sozinho.
  const tabs: { id: string; label: string }[] = [];
  const panels: React.ReactNode[] = [];

  tabs.push({ id: "overview", label: "Visão geral" });
  panels.push(
    <SectionBoundary key="overview" label="a visão geral">
      <Suspense fallback={<PanelSkeleton />}>
        <OverviewPanel user={user} patientId={patient.id} canAddNote={patient.lgpdStatus !== "anonymized"} />
      </Suspense>
    </SectionBoundary>,
  );

  tabs.push({ id: "details", label: "Dados" });
  panels.push(
    <SectionBoundary key="details" label="os dados do contato">
      <Suspense fallback={<PanelSkeleton />}>
        <DetailsPanel user={user} patient={patient} canEditDetails={canEditPersonalData} canManageContact={canEditDetails} isManagement={isManagement} cfErr={cfErr} insErr={insErr} cfOk={cfOk} insOk={insOk} />
      </Suspense>
    </SectionBoundary>,
  );

  if (showConversations) {
    tabs.push({ id: "conversations", label: "Conversas" });
    panels.push(
      <SectionBoundary key="conversations" label="as conversas">
        <Suspense fallback={<PanelSkeleton />}>
          <ConversationsPanel user={user} patientId={patient.id} />
        </Suspense>
      </SectionBoundary>,
    );
  }

  tabs.push({ id: "appointments", label: "Consultas" });
  panels.push(
    <SectionBoundary key="appointments" label="as consultas">
      <Suspense fallback={<PanelSkeleton />}>
        <AppointmentsPanel user={user} patientId={patient.id} />
      </Suspense>
    </SectionBoundary>,
  );

  if (showFinancial) {
    tabs.push({ id: "financial", label: "Financeiro" });
    panels.push(
      <SectionBoundary key="financial" label="o financeiro">
        <Suspense fallback={<PanelSkeleton />}>
          <FinancialPanel user={user} patientId={patient.id} />
        </Suspense>
      </SectionBoundary>,
    );
  }

  if (canViewClinical) {
    tabs.push({ id: "clinical", label: "Clínico" });
    panels.push(
      <SectionBoundary key="clinical" label="o clínico">
        <Suspense fallback={<PanelSkeleton />}>
          <ClinicalPanel
            user={user}
            patientId={patient.id}
            canWriteRecord={canWriteRecord}
            EncounterActions={<><AiConsult patientId={patient.id} consentGranted={patient.consentStatus === "granted"} /><EncounterForm patientId={patient.id} /></>}
          />
        </Suspense>
      </SectionBoundary>,
    );
  }

  return (
    <div className="stagger">
      <RecentPatientTracker id={patient.id} name={patient.name} />
      <BackButton fallbackHref="/pacientes" label="Pacientes" className="link inline-flex items-center gap-1 text-sm font-medium" />

      {/* Alerta de segurança (alergias) visível a todos os perfis, inclusive o
          balcão, conforme spec 5.3/8.0. */}
      {allergyList.length > 0 ? (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-50 px-4 py-2.5 text-danger">
          <IconHeart className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            <div className="text-sm font-bold uppercase tracking-wide">Alergias</div>
            <div className="text-sm font-medium">{allergyList.join(" · ")}</div>
          </div>
        </div>
      ) : null}

      {/* Indicador de possíveis duplicados (spec 5.3): só p/ gestão (oferece mesclar);
          carrega sozinho e, por ser opcional, some silenciosamente em caso de erro. */}
      {isManagement ? (
        <SectionBoundary silent>
          <Suspense fallback={null}>
            <DuplicatesIndicator user={user} patientId={patient.id} patientName={patient.name} phone={patient.phone} email={patient.email} document={patient.document} />
          </Suspense>
        </SectionBoundary>
      ) : null}

      {patient.lgpdStatus === "anonymized" ? (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-line bg-surface-2 px-4 py-2.5">
          <IconLock className="mt-0.5 h-5 w-5 shrink-0 text-faint" />
          <div>
            <div className="text-sm font-semibold text-ink">Titular anonimizado (LGPD)</div>
            <div className="text-xs text-muted">
              Os dados pessoais foram removidos a pedido{patient.anonymizedAt ? ` em ${patient.anonymizedAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : ""}. O prontuário e o financeiro foram preservados por retenção legal.
            </div>
          </div>
        </div>
      ) : null}

      {patient.archivedAt ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn/30 bg-warn-50 px-4 py-2.5">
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
                    {new Date(patient.birthDate).toLocaleDateString("pt-BR", { timeZone: "UTC" })}{age !== null ? ` (${age} anos)` : ""}
                  </span>
                ) : null}
                {patient.source ? <span className="text-faint">Origem: {patient.source}</span> : null}
                {patient.sourceChannel ? <span className="text-faint">Canal: {patient.sourceChannel}</span> : null}
                {patient.sourceCampaign ? <span className="text-faint">Campanha: {patient.sourceCampaign}</span> : null}
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className={`badge ${currentStage?.badge ?? colorBadge("slate")}`}>{currentStage?.label ?? patient.stage}</span>
            {canBook ? (
              <Link href={`/agenda?paciente=${patient.id}#novo`} className="btn btn-sm btn-primary" data-book-appointment>
                <IconCalendar className="h-4 w-4" /> Agendar<LinkPending />
              </Link>
            ) : null}
            {wa ? (
              <a href={wa} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa"><IconPhone className="h-4 w-4" /> WhatsApp</a>
            ) : null}
            {/* §12 — direitos do titular a partir da ficha: dono/admin atende aqui
                um pedido de exportação/exclusão sem procurar a pessoa na tela de LGPD. */}
            {canManageLgpd(user.role) ? (
              <Link href={`/configuracoes/lgpd?p=${patient.id}`} className="btn btn-sm btn-outline" data-lgpd-link title="Consentimento, exportação e exclusão (LGPD) deste titular">
                <IconLock className="h-4 w-4" /> LGPD<LinkPending />
              </Link>
            ) : null}
          </div>
        </div>

        <form action={setPatientStage} className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <input type="hidden" name="id" value={patient.id} />
          <label htmlFor="patient-stage" className="text-xs font-medium text-muted">Etapa no funil</label>
          <select id="patient-stage" name="stage" defaultValue={patient.stage} className="select max-w-[200px] py-2">
            {stageDefs.map((s) => (
              <option key={s.key} value={s.key}>{s.label}</option>
            ))}
            {!stageDefs.some((s) => s.key === patient.stage) && (
              <option value={patient.stage}>{currentStage?.label ?? patient.stage}</option>
            )}
          </select>
          {/* Motivo da perda (§6.2): usado quando a etapa escolhida é do tipo perda. */}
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
          <p className="mt-1 text-xs font-medium text-danger" data-current-loss-reason>Motivo da perda: {patient.lossReason}</p>
        )}

        {/* Mover o contato entre funis (§2 "sales funnel, clinical funnel"): só quando
            há mais de um funil. Trocar de funil zera para a primeira etapa do destino,
            então é uma ação com resultado explícito (ToastForm) — nunca sucesso cego. */}
        {pipeList.length > 1 && patient.lgpdStatus !== "anonymized" && (
          <ToastForm action={setPatientPipeline} className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3" data-pipeline-form>
            <input type="hidden" name="id" value={patient.id} />
            <label htmlFor="patient-pipeline" className="text-xs font-medium text-muted">Funil</label>
            <select id="patient-pipeline" name="pipelineId" defaultValue={stagePipelineId ?? ""} className="select max-w-[220px] py-2" data-patient-pipeline>
              {pipeList.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Movendo...">Mover de funil</SubmitButton>
            <span className="w-full text-[11px] leading-snug text-muted">O contato entra na primeira etapa do funil escolhido.</span>
          </ToastForm>
        )}

        {/* Responsável pelo contato (spec 5.3 "change stage/owner/tags"). É o
            dono do lead/paciente no CRM — distinto do responsável legal (menor). */}
        {canAssignOwner ? (
          <form action={setContactOwner} className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
            <input type="hidden" name="id" value={patient.id} />
            <label htmlFor="contact-owner" className="text-xs font-medium text-muted">Responsável pelo contato</label>
            <select id="contact-owner" name="ownerId" defaultValue={patient.ownerId ?? ""} className="select max-w-[220px] py-2" data-contact-owner>
              <option value="">Sem responsável</option>
              {staffOpts.map((u) => (
                <option key={u.id} value={u.id}>{u.name}</option>
              ))}
            </select>
            <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Atualizando...">Atualizar</SubmitButton>
          </form>
        ) : (
          <div className="mt-3 border-t border-line pt-3 text-xs text-muted" data-contact-owner-readonly>
            Responsável pelo contato: <span className="font-medium text-ink">{ownerName ?? "Sem responsável"}</span>
          </div>
        )}

        <TagEditor patientId={patient.id} tags={patientTagList} catalog={tagCatalog} canEdit={canAssignOwner} />
      </div>

      {/* Resumo rápido (carrega sozinho). Os totais financeiros só p/ finance.view. */}
      <div className="mt-4">
        <SectionBoundary label="o resumo">
          <Suspense fallback={<SummarySkeleton />}>
            <QuickSummary user={user} patientId={patient.id} showFinancial={showFinancial} />
          </Suspense>
        </SectionBoundary>
      </div>

      {patient.notes ? (
        <div className="card card-pad mt-4">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Observações</div>
          <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-muted">{patient.notes}</p>
        </div>
      ) : null}

      {/* Contato 360: abas por permissão (spec 5.3) */}
      <div className="mt-6">
        <Tabs tabs={tabs} label="Seções do contato">{panels}</Tabs>
      </div>
    </div>
  );
}
