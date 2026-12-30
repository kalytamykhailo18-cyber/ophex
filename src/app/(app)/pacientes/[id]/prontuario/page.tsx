import Link from "next/link";
import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, desc, eq, or, isNull, ne, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  patients,
  clinics,
  encounters,
  problems,
  medications,
  prescriptions,
  examRequests,
  procedures,
  documents,
  referrals,
  services,
  appointments,
  auditLogs,
  users,
} from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { clinicDate } from "@/lib/format";
import { logAudit } from "@/lib/audit";
import SafetyHeader from "@/components/pacientes/SafetyHeader";
import { ProblemForm, MedicationForm, SafetyForm } from "@/components/pacientes/ClinicalForms";
import StartEncounterButton from "@/components/pacientes/StartEncounterButton";
import NewPrescriptionButton from "@/components/pacientes/NewPrescriptionButton";
import NewExamButton from "@/components/pacientes/NewExamButton";
import NewProcedureButton from "@/components/pacientes/NewProcedureButton";
import { NewReferralButton } from "@/components/pacientes/ReferralForms";
import { referralStatusLabel, referralStatusBadge, referralTypeLabel } from "@/lib/referrals";
import { examStatusLabel, examStatusBadge } from "@/lib/exams";
import { ClinicalToggle } from "@/components/pacientes/ClinicalListActions";
import PrintRecordButton from "@/components/pacientes/PrintRecordButton";
import { FilterSubmit } from "@/components/ui/FilterSubmit";
import RecordSummaryButton from "@/components/pacientes/RecordSummaryButton";
import { saoPauloWallNow } from "@/lib/tz";
import {
  IconActivity,
  IconHeart,
  IconClock,
  IconChart,
  IconBolt,
  IconArrowRight,
  IconMessage,
  IconChevron,
} from "@/components/icons";

export const metadata = { title: "Prontuário" };

const rxLabel: Record<string, string> = {
  draft: "Rascunho",
  signature_pending: "Pendente",
  signed: "Assinada",
  signature_failed: "Falhou",
  canceled: "Cancelada",
};
const rxBadge: Record<string, string> = {
  draft: "badge-warn",
  signature_pending: "badge-warn",
  signed: "badge-success",
  signature_failed: "badge-danger",
  canceled: "badge-muted",
};
// dt/dtime formatam instantes REAIS (createdAt da timeline, "Impresso em" agora,
// createdAt da auditoria) no fuso da clínica (Brasília) — sem timeZone sairiam no
// fuso do servidor (UTC), ~3h adiantados e com o dia errado perto da meia-noite.
// ATENÇÃO: o horário de CONSULTA (startsAt de lastVisit/nextAppt, mais abaixo) é
// flutuante e renderiza SEM timeZone para bater com a agenda (INC351) — não use
// estes formatadores para ele.
const dt = (d: Date) =>
  d.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" });
const dtime = (d: Date) =>
  d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });

type TimelineEntry = {
  id: string;
  kind: "encounter" | "problem" | "medication" | "prescription" | "exam" | "procedure" | "referral";
  at: Date;
  author: string | null;
  title: string;
  summary: string;
  badge?: string;
  href?: string;
  draft?: boolean;
  search: string;
};

export default async function ProntuarioPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ type?: string; q?: string }>;
}) {
  const { id } = await params;
  const { type: typeParam, q: qParam } = await searchParams;
  const user = await requireUser();
  await requireCap(user, "patients.view");

  const rows = await db
    .select({
      id: patients.id,
      name: patients.name,
      birthDate: patients.birthDate,
      sex: patients.sex,
      allergies: patients.allergies,
      riskFlags: patients.riskFlags,
      payerType: patients.payerType,
      insuranceName: patients.insuranceName,
      responsibleName: patients.responsibleName,
      responsiblePhone: patients.responsiblePhone,
      consentStatus: patients.consentStatus,
      archivedAt: patients.archivedAt,
      lgpdStatus: patients.lgpdStatus,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);

  const patient = rows[0];
  if (!patient) notFound();

  // Visão clínica: médico (seu paciente), admin e dono (acesso auditado). Papéis
  // não-clínicos (secretária, gerente) veem apenas o subconjunto administrativo
  // de segurança (alergias), nunca as notas. Autoria é só do médico (spec 8.1).
  const canViewClinical = user.role === "doctor" || user.role === "admin" || user.role === "owner";
  // Titular anonimizado (LGPD §12): o prontuário é preservado só para LEITURA por
  // retenção legal — nenhuma autoria clínica nova (atendimento, problema, medicação,
  // receita, exame, procedimento, encaminhamento). Zera canAuthor para esconder TODA
  // affordance de escrita de uma vez; o servidor também recusa (ex.: encounters/dental).
  const isAnonymized = patient.lgpdStatus === "anonymized";
  const canAuthor = user.role === "doctor" && !isAnonymized;
  const isManagement = user.role === "owner" || user.role === "admin" || user.role === "manager";

  // Abrir o prontuário é, em si, um evento auditado (spec 8.1 / 5.3). Quem vê só
  // o subconjunto administrativo gera um registro mais leve de acesso.
  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: canViewClinical ? "clinical.record.open" : "clinical.record.open_restricted",
      targetType: "patient",
      targetId: patient.id,
      targetLabel: patient.name,
      detail: canViewClinical
        ? "Abriu o prontuário clínico"
        : "Abriu o prontuário (apenas o subconjunto administrativo)",
    },
  );

  const safetyHeader = (
    <SafetyHeader
      patient={patient}
      right={
        <Link href={`/pacientes/${patient.id}`} className="btn btn-sm btn-outline">
          Ver contato 360
        </Link>
      }
    />
  );

  const backLink = (
    <BackButton fallbackHref={`/pacientes/${patient.id}`} label="Voltar ao contato" className="link inline-flex items-center gap-1 text-sm font-medium" />
  );

  // ---- Subconjunto administrativo (papéis não-clínicos) --------------------
  if (!canViewClinical) {
    return (
      <div>
        {backLink}
        <div className="mt-3">{safetyHeader}</div>
        <div className="empty">
          <IconActivity className="mb-2 h-6 w-6 text-faint" />
          <p className="text-sm font-medium text-ink">Prontuário clínico restrito</p>
          <p className="mt-1 max-w-md text-xs text-muted">
            O seu perfil enxerga apenas os alertas de segurança do paciente (alergias e risco), nunca as notas clínicas.
            O acesso ao prontuário completo depende de uma liberação clínica e fica registrado.
          </p>
          <Link href={`/pacientes/${id}/prontuario/documentos`} className="mt-3 text-xs link">
            Documentos administrativos
          </Link>
        </div>
      </div>
    );
  }

  // ---- Visão clínica completa ---------------------------------------------
  const [problemRows, medRows, encRows, apptRows, accessRows, rxRows, examRows, procRows, docRows, serviceOptions, referralRows, refTargets] = await Promise.all([
    db
      .select({
        id: problems.id,
        code: problems.code,
        label: problems.label,
        status: problems.status,
        note: problems.note,
        onsetDate: problems.onsetDate,
        resolvedAt: problems.resolvedAt,
        createdAt: problems.createdAt,
        author: users.name,
      })
      .from(problems)
      .leftJoin(users, eq(problems.createdBy, users.id))
      .where(and(eq(problems.patientId, id), tenantFilter(user, problems.companyId, problems.clinicId)))
      .orderBy(desc(problems.createdAt)),
    db
      .select({
        id: medications.id,
        name: medications.name,
        dose: medications.dose,
        frequency: medications.frequency,
        status: medications.status,
        startedOn: medications.startedOn,
        stoppedAt: medications.stoppedAt,
        createdAt: medications.createdAt,
        author: users.name,
      })
      .from(medications)
      .leftJoin(users, eq(medications.createdBy, users.id))
      .where(and(eq(medications.patientId, id), tenantFilter(user, medications.companyId, medications.clinicId)))
      .orderBy(desc(medications.createdAt)),
    db
      .select({
        id: encounters.id,
        status: encounters.status,
        happenedAt: encounters.happenedAt,
        complaint: encounters.complaint,
        notes: encounters.notes,
        assessment: encounters.assessment,
        plan: encounters.plan,
        diagnosis: encounters.diagnosis,
        author: users.name,
      })
      .from(encounters)
      .leftJoin(users, eq(encounters.doctorId, users.id))
      .where(and(eq(encounters.patientId, id), tenantFilter(user, encounters.companyId, encounters.clinicId)))
      .orderBy(desc(encounters.happenedAt)),
    db
      .select({ startsAt: appointments.startsAt, status: appointments.status })
      .from(appointments)
      .where(and(eq(appointments.patientId, id), tenantFilter(user, appointments.companyId, appointments.clinicId)))
      .orderBy(desc(appointments.startsAt)),
    isManagement
      ? db
          .select({
            id: auditLogs.id,
            actorName: auditLogs.actorName,
            action: auditLogs.action,
            createdAt: auditLogs.createdAt,
          })
          .from(auditLogs)
          .where(
            and(
              eq(auditLogs.companyId, user.companyId),
              eq(auditLogs.targetId, id),
              or(eq(auditLogs.action, "clinical.record.open"), eq(auditLogs.action, "clinical.record.open_restricted")),
            ),
          )
          .orderBy(desc(auditLogs.createdAt))
      : Promise.resolve([] as { id: string; actorName: string; action: string; createdAt: Date }[]),
    db
      .select({ id: prescriptions.id, status: prescriptions.status, controlled: prescriptions.controlled, createdAt: prescriptions.createdAt })
      .from(prescriptions)
      .where(and(eq(prescriptions.patientId, id), tenantFilter(user, prescriptions.companyId, prescriptions.clinicId)))
      .orderBy(desc(prescriptions.createdAt)),
    db
      .select({ id: examRequests.id, status: examRequests.status, critical: examRequests.critical, abnormal: examRequests.abnormal, createdAt: examRequests.createdAt })
      .from(examRequests)
      .where(and(eq(examRequests.patientId, id), tenantFilter(user, examRequests.companyId, examRequests.clinicId)))
      .orderBy(desc(examRequests.createdAt)),
    db
      .select({ id: procedures.id, name: procedures.name, performedAt: procedures.performedAt, requiresConsent: procedures.requiresConsent, consentAttached: procedures.consentAttached, chargeId: procedures.chargeId })
      .from(procedures)
      .where(and(eq(procedures.patientId, id), tenantFilter(user, procedures.companyId, procedures.clinicId)))
      .orderBy(desc(procedures.performedAt)),
    db
      .select({ id: documents.id, fileName: documents.fileName, category: documents.category, source: documents.source, createdAt: documents.createdAt })
      .from(documents)
      .where(and(eq(documents.patientId, id), tenantFilter(user, documents.companyId, documents.clinicId), isNull(documents.supersededById), isNull(documents.deletedAt)))
      .orderBy(desc(documents.createdAt)),
    user.role === "doctor"
      ? db
          .select({ id: services.id, name: services.name, requiresConsent: services.requiresConsent })
          .from(services)
          .where(and(eq(services.companyId, user.companyId), eq(services.active, true)))
          .orderBy(services.name)
      : Promise.resolve([] as { id: string; name: string; requiresConsent: boolean }[]),
    db
      .select({
        id: referrals.id,
        type: referrals.type,
        status: referrals.status,
        specialty: referrals.specialty,
        toDoctorId: referrals.toDoctorId,
        toExternalName: referrals.toExternalName,
        toDoctorName: users.name,
        createdAt: referrals.createdAt,
      })
      .from(referrals)
      .leftJoin(users, eq(referrals.toDoctorId, users.id))
      .where(and(eq(referrals.patientId, id), tenantFilter(user, referrals.companyId, referrals.clinicId)))
      .orderBy(desc(referrals.createdAt)),
    // Alvos internos: outros profissionais clínicos ativos da empresa (nunca o próprio médico).
    user.role === "doctor"
      ? db
          .select({ id: users.id, name: users.name, role: users.role, specialty: users.specialty })
          .from(users)
          .where(and(eq(users.companyId, user.companyId), eq(users.active, true), ne(users.id, user.id), inArray(users.role, ["doctor", "admin", "owner"])))
          .orderBy(users.name)
      : Promise.resolve([] as { id: string; name: string; role: string; specialty: string | null }[]),
  ]);

  const now = new Date();
  // startsAt é flutuante (hora de parede de SP); para decidir "próxima/última"
  // compara-se contra o agora no mesmo referencial de parede, senão na faixa de 3h
  // uma consulta de hoje de manhã é rotulada errado como passada/futura.
  const nowWall = saoPauloWallNow();
  const nextAppt = [...apptRows]
    .reverse()
    .find((a) => a.startsAt > nowWall && (a.status === "scheduled" || a.status === "confirmed"));
  const lastVisit = apptRows.find((a) => a.startsAt <= nowWall && a.status === "done");

  const activeProblems = problemRows.filter((p) => p.status === "active");
  const resolvedProblems = problemRows.filter((p) => p.status === "resolved");
  const currentMeds = medRows.filter((m) => m.status === "current");
  const pastMeds = medRows.filter((m) => m.status === "stopped");

  // Linha do tempo clínica unificada (spec 8.1).
  const entries: TimelineEntry[] = [
    ...encRows.map((e): TimelineEntry => ({
      id: `enc-${e.id}`,
      kind: "encounter",
      at: e.happenedAt,
      author: e.author,
      title: e.complaint?.trim() || "Atendimento",
      summary: e.notes?.trim() || e.assessment?.trim() || e.plan?.trim() || (e.status === "draft" ? "Rascunho em edição." : ""),
      badge: e.diagnosis?.trim() || undefined,
      href: `/pacientes/${id}/prontuario/atendimento/${e.id}`,
      draft: e.status === "draft",
      search: `${e.complaint ?? ""} ${e.notes ?? ""} ${e.assessment ?? ""} ${e.plan ?? ""} ${e.diagnosis ?? ""}`.toLowerCase(),
    })),
    ...problemRows.map((p): TimelineEntry => ({
      id: `prob-${p.id}`,
      kind: "problem",
      at: p.createdAt,
      author: p.author,
      title: `Problema: ${p.label}`,
      summary: p.status === "resolved" ? "Marcado como resolvido." : "Adicionado à lista de problemas.",
      badge: p.code?.trim() || undefined,
      search: `${p.label} ${p.code ?? ""}`.toLowerCase(),
    })),
    ...medRows.map((m): TimelineEntry => ({
      id: `med-${m.id}`,
      kind: "medication",
      at: m.createdAt,
      author: m.author,
      title: `Medicação: ${m.name}`,
      summary: [m.dose, m.frequency].filter(Boolean).join(" · ") || "Reconciliação de medicação.",
      search: `${m.name} ${m.dose ?? ""} ${m.frequency ?? ""}`.toLowerCase(),
    })),
    // Artefatos clínicos no mesmo fio, pesquisável e sem o teto das listas laterais
    // (as laterais mostram só os mais recentes; aqui o histórico é completo).
    ...rxRows.map((r): TimelineEntry => ({
      id: `rx-${r.id}`,
      kind: "prescription",
      at: r.createdAt,
      author: null,
      title: r.controlled ? "Receita (controlada)" : "Receita",
      summary: rxLabel[r.status] ?? r.status,
      badge: r.controlled ? "controlada" : undefined,
      href: `/pacientes/${id}/prontuario/receita/${r.id}`,
      search: `receita ${rxLabel[r.status] ?? ""} ${r.controlled ? "controlada" : ""}`.toLowerCase(),
    })),
    ...examRows.map((e): TimelineEntry => ({
      id: `exam-${e.id}`,
      kind: "exam",
      at: e.createdAt,
      author: null,
      title: "Pedido de exame",
      summary: examStatusLabel[e.status] ?? e.status,
      badge: e.critical ? "crítico" : e.abnormal ? "alterado" : undefined,
      href: `/pacientes/${id}/prontuario/exame/${e.id}`,
      search: `exame ${examStatusLabel[e.status] ?? ""} ${e.critical ? "crítico" : ""} ${e.abnormal ? "alterado" : ""}`.toLowerCase(),
    })),
    ...procRows.map((p): TimelineEntry => ({
      id: `proc-${p.id}`,
      kind: "procedure",
      at: p.performedAt,
      author: null,
      title: `Procedimento: ${p.name}`,
      summary: p.requiresConsent && !p.consentAttached ? "Sem termo de consentimento." : "",
      href: `/pacientes/${id}/prontuario/procedimento/${p.id}`,
      search: `procedimento ${p.name}`.toLowerCase(),
    })),
    ...referralRows.map((r): TimelineEntry => ({
      id: `ref-${r.id}`,
      kind: "referral",
      at: r.createdAt,
      author: null,
      title: `Encaminhamento: ${r.type === "internal" ? (r.toDoctorName ?? "Profissional da clínica") : (r.toExternalName ?? "Externo")}`,
      summary: [referralTypeLabel(r.type), r.specialty].filter(Boolean).join(" · "),
      badge: referralStatusLabel(r.status),
      href: `/pacientes/${id}/prontuario/encaminhamento/${r.id}`,
      search: `encaminhamento ${r.specialty ?? ""} ${r.toDoctorName ?? ""} ${r.toExternalName ?? ""}`.toLowerCase(),
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  const activeType = ["encounter", "problem", "medication", "prescription", "exam", "procedure", "referral"].includes(typeParam ?? "") ? typeParam! : "all";
  const q = (qParam ?? "").trim().toLowerCase();
  const visibleEntries = entries.filter((e) => {
    if (activeType !== "all" && e.kind !== activeType) return false;
    if (q && !e.search.includes(q)) return false;
    return true;
  });

  const typeFilters: { value: string; label: string }[] = [
    { value: "all", label: "Tudo" },
    { value: "encounter", label: "Atendimentos" },
    { value: "problem", label: "Problemas" },
    { value: "medication", label: "Medicações" },
    { value: "prescription", label: "Receitas" },
    { value: "exam", label: "Exames" },
    { value: "procedure", label: "Procedimentos" },
    { value: "referral", label: "Encaminhamentos" },
  ];
  const filterHref = (t: string) => {
    const sp = new URLSearchParams();
    if (t !== "all") sp.set("type", t);
    if (q) sp.set("q", q);
    const s = sp.toString();
    return s ? `?${s}` : "?";
  };
  const kindIcon: Record<TimelineEntry["kind"], React.ReactNode> = {
    encounter: <IconActivity className="h-4 w-4" />,
    problem: <IconHeart className="h-4 w-4" />,
    medication: <IconClock className="h-4 w-4" />,
    prescription: <IconMessage className="h-4 w-4" />,
    exam: <IconChart className="h-4 w-4" />,
    procedure: <IconBolt className="h-4 w-4" />,
    referral: <IconArrowRight className="h-4 w-4" />,
  };

  return (
    <div>
      {backLink}
      {/* Cabeçalho só da impressão (§467): dá contexto na folha, onde não há app. */}
      <div className="print-only mb-4">
        <h1 className="text-lg font-bold text-ink">Prontuário — {patient.name}</h1>
        <p className="text-xs text-muted">{patient.clinicName} · Impresso em {dtime(now)} por {user.name}</p>
      </div>
      <div className="mt-3">{safetyHeader}</div>

      {isAnonymized ? (
        <div className="anim-field mt-3 flex items-start gap-2 rounded-xl border border-line bg-surface-2 px-4 py-2.5 no-print" data-record-anonymized>
          <div>
            <div className="text-sm font-semibold text-ink">Titular anonimizado (LGPD)</div>
            <div className="text-xs text-muted">O prontuário foi preservado por retenção legal e fica em leitura. Não há novos registros clínicos (atendimento, problema, medicação, receita, exame, procedimento ou encaminhamento).</div>
          </div>
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-3">
        {/* Linha do tempo clínica */}
        <div className="lg:col-span-2 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="section-title">Linha do tempo clínica</h2>
            <div className="flex items-center gap-2">
              <PrintRecordButton label="Imprimir prontuário" />
              {canAuthor ? <StartEncounterButton patientId={patient.id} /> : null}
            </div>
          </div>

          <form method="get" className="flex flex-wrap items-center gap-2">
            <div className="flex flex-wrap gap-1">
              {typeFilters.map((f) => (
                <Link
                  key={f.value}
                  href={filterHref(f.value)}
                  aria-current={activeType === f.value || undefined}
                  className="chip"
                >
                  {f.label}
                </Link>
              ))}
            </div>
            <input
              name="q"
              defaultValue={q}
              placeholder="Buscar no prontuário"
              className="input w-auto flex-1"
            />
            {activeType !== "all" ? <input type="hidden" name="type" value={activeType} /> : null}
            <FilterSubmit className="btn btn-sm btn-outline" pendingLabel="Buscando...">Buscar</FilterSubmit>
            {activeType !== "all" || q ? (
              <Link href="?" className="btn btn-sm btn-ghost" data-timeline-clear>Limpar</Link>
            ) : null}
          </form>

          {/* §8c — resumo do prontuário por IA, para apoio da equipe (acesso logado). */}
          <RecordSummaryButton patientId={patient.id} />

          {entries.length === 0 ? (
            <div className="empty">
              <IconActivity className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Sem histórico clínico ainda</p>
              <p className="mt-1 text-xs text-muted">
                {canAuthor ? "Comece registrando o primeiro atendimento." : "Nenhum atendimento foi registrado para este paciente."}
              </p>
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="empty">
              <p className="text-sm font-medium text-ink">Nada neste filtro</p>
              <p className="mt-1 text-xs text-muted">Ajuste o tipo ou a busca.</p>
              <Link href="?" className="mt-3 text-xs link" data-timeline-clear-empty>Limpar filtros</Link>
            </div>
          ) : (
            <ul className="stagger-cards space-y-3" data-timeline>
              {visibleEntries.map((e) => (
                <li key={e.id} className="card card-pad" data-timeline-entry data-entry-kind={e.kind}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-faint">
                      <span className="text-muted">{kindIcon[e.kind]}</span>
                      {dt(e.at)}
                      {e.author ? <span>· {e.author}</span> : null}
                    </div>
                    {e.badge ? <span className="badge badge-muted">{e.badge}</span> : null}
                  </div>
                  <div className="mt-1 flex items-center gap-2">
                    {e.href ? (
                      <Link href={e.href} className="text-sm link font-semibold">{e.title}</Link>
                    ) : (
                      <span className="text-sm font-semibold text-ink">{e.title}</span>
                    )}
                    {e.draft ? <span className="badge badge-warn">Rascunho</span> : null}
                  </div>
                  {e.summary ? (
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-muted">{e.summary}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {isManagement ? (
            <div className="card card-pad">
              <h2 className="text-sm font-semibold text-ink">Quem acessou este prontuário</h2>
              <p className="mt-0.5 text-xs text-muted">Cada abertura do prontuário é registrada (postura de auditoria, spec 8.1).</p>
              {accessRows.length === 0 ? (
                <p className="mt-2 text-xs text-faint">Nenhum acesso registrado ainda.</p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {accessRows.slice(0, 15).map((a) => (
                    <li key={a.id} className="flex items-center justify-between text-xs">
                      <span className="text-ink">
                        {a.actorName}
                        {a.action === "clinical.record.open_restricted" ? " (subconjunto administrativo)" : ""}
                      </span>
                      <span className="text-faint">{dtime(a.createdAt)}</span>
                    </li>
                  ))}
                  {accessRows.length > 15 ? (
                    <li className="pt-1 text-[11px] text-faint" data-access-capped>Mostrando os 15 acessos mais recentes de {accessRows.length}.</li>
                  ) : null}
                </ul>
              )}
            </div>
          ) : null}
        </div>

        {/* Trilhos laterais: problemas, medicações, segurança */}
        <div className="space-y-4">
          <div className="card card-pad">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Lista de problemas</h2>
              <span className="text-xs text-faint">{activeProblems.length} ativo(s)</span>
            </div>
            {problemRows.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhum problema registrado.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {activeProblems.concat(resolvedProblems).map((p) => (
                  <li key={p.id} className="flex items-start justify-between gap-2">
                    <div>
                      <div className={`text-sm font-medium ${p.status === "resolved" ? "text-faint line-through" : "text-ink"}`}>
                        {p.label}
                        {p.code ? <span className="ml-1 text-xs text-faint">{p.code}</span> : null}
                      </div>
                      <div className="text-[11px] text-faint">
                        {p.status === "resolved" ? "Resolvido" : "Ativo"}
                        {p.onsetDate ? ` · início ${new Date(p.onsetDate).toLocaleDateString("pt-BR")}` : ""}
                      </div>
                    </div>
                    {canAuthor ? (
                      <ClinicalToggle id={p.id} kind="problem" active={p.status === "active"} />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {canAuthor ? <div className="mt-3"><ProblemForm patientId={patient.id} /></div> : null}
          </div>

          <div className="card card-pad">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Medicações</h2>
              <span className="text-xs text-faint">{currentMeds.length} em uso</span>
            </div>
            {medRows.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhuma medicação registrada.</p>
            ) : (
              <ul className="mt-2 space-y-2">
                {currentMeds.concat(pastMeds).map((m) => (
                  <li key={m.id} className="flex items-start justify-between gap-2">
                    <div>
                      <div className={`text-sm font-medium ${m.status === "stopped" ? "text-faint line-through" : "text-ink"}`}>
                        {m.name}
                      </div>
                      <div className="text-[11px] text-faint">
                        {[m.dose, m.frequency].filter(Boolean).join(" · ") || "—"}
                        {m.status === "stopped" ? " · suspensa" : ""}
                      </div>
                    </div>
                    {canAuthor ? (
                      <ClinicalToggle id={m.id} kind="medication" active={m.status === "current"} />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {canAuthor ? <div className="mt-3"><MedicationForm patientId={patient.id} /></div> : null}
          </div>

          <div className="card card-pad">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Receitas</h2>
              <span className="text-xs text-faint">{rxRows.length}</span>
            </div>
            {rxRows.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhuma receita.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {rxRows.slice(0, 8).map((r) => (
                  <li key={r.id}>
                    <Link href={`/pacientes/${id}/prontuario/receita/${r.id}`} className="group -mx-1.5 flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-sm transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                      <span className="text-ink transition-colors group-hover:text-brand">
                        {clinicDate(r.createdAt)}
                        {r.controlled ? <span className="ml-1 text-[11px] text-danger">controlada</span> : null}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className={`badge ${rxBadge[r.status] ?? "badge-muted"}`}>{rxLabel[r.status] ?? r.status}</span>
                        <IconChevron className="h-3.5 w-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {canAuthor ? <div className="mt-3"><NewPrescriptionButton patientId={patient.id} /></div> : null}
          </div>

          <div className="card card-pad">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Exames</h2>
              <span className="text-xs text-faint">{examRows.length}</span>
            </div>
            {examRows.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhum pedido de exame.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {examRows.slice(0, 8).map((e) => (
                  <li key={e.id}>
                    <Link href={`/pacientes/${id}/prontuario/exame/${e.id}`} className="group -mx-1.5 flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-sm transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                      <span className="text-ink transition-colors group-hover:text-brand">
                        {clinicDate(e.createdAt)}
                        {e.critical ? <span className="ml-1 text-[11px] text-danger">crítico</span> : e.abnormal ? <span className="ml-1 text-[11px] text-warn">alterado</span> : null}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className={`badge ${examStatusBadge[e.status] ?? "badge-muted"}`}>{examStatusLabel[e.status] ?? e.status}</span>
                        <IconChevron className="h-3.5 w-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {canAuthor ? <div className="mt-3"><NewExamButton patientId={patient.id} /></div> : null}
          </div>

          <div className="card card-pad">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Procedimentos</h2>
              <span className="text-xs text-faint">{procRows.length}</span>
            </div>
            {procRows.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhum procedimento registrado.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {procRows.slice(0, 8).map((p) => (
                  <li key={p.id}>
                    <Link href={`/pacientes/${id}/prontuario/procedimento/${p.id}`} className="group -mx-1.5 flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-sm transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                      <span className="text-ink transition-colors group-hover:text-brand">
                        {p.name}
                        {p.requiresConsent && !p.consentAttached ? <span className="ml-1 text-[11px] text-warn">sem termo</span> : null}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="text-[11px] text-faint">{clinicDate(p.performedAt)}</span>
                        <IconChevron className="h-3.5 w-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {canAuthor ? <div className="mt-3"><NewProcedureButton patientId={patient.id} services={serviceOptions} /></div> : null}
          </div>

          <div className="card card-pad">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Documentos</h2>
              <span className="text-xs text-faint">{docRows.length}</span>
            </div>
            {docRows.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhum documento anexado.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {docRows.slice(0, 6).map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="truncate text-ink">{d.fileName}</span>
                    <span className="shrink-0 text-[11px] text-faint">{clinicDate(d.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
            <Link href={`/pacientes/${id}/prontuario/documentos`} className="mt-3 inline-block text-xs link">Abrir galeria de documentos</Link>
          </div>

          <div className="card card-pad" data-odontograma-card>
            <h2 className="text-sm font-semibold text-ink">Odontograma</h2>
            <p className="mt-2 text-xs text-muted">Mapa dentário com a condição e a evolução de cada dente.</p>
            <Link href={`/pacientes/${id}/prontuario/odontograma`} className="mt-3 inline-block text-xs link" data-odontograma-link>Abrir odontograma</Link>
          </div>

          <div className="card card-pad" data-clinical-docs-card>
            <h2 className="text-sm font-semibold text-ink">Documentos clínicos</h2>
            <p className="mt-2 text-xs text-muted">Atestados, declarações e relatórios a partir de modelos, impressos ou assinados.</p>
            <Link href={`/pacientes/${id}/prontuario/documentos-clinicos`} className="mt-3 inline-block text-xs link" data-clinical-docs-link>Abrir documentos clínicos</Link>
          </div>

          <div className="card card-pad">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-ink">Encaminhamentos</h2>
              <span className="text-xs text-faint">{referralRows.length}</span>
            </div>
            {referralRows.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Nenhum encaminhamento registrado.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {referralRows.slice(0, 8).map((r) => (
                  <li key={r.id}>
                    <Link href={`/pacientes/${id}/prontuario/encaminhamento/${r.id}`} className="group -mx-1.5 flex items-center justify-between gap-2 rounded-md px-1.5 py-1 text-sm transition-colors hover:bg-brand-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                      <span className="truncate text-ink transition-colors group-hover:text-brand">
                        {r.type === "internal" ? (r.toDoctorName ?? "Profissional da clínica") : (r.toExternalName ?? "Externo")}
                        <span className="ml-1 text-[11px] text-faint">· {referralTypeLabel(r.type).toLowerCase()}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className={`badge ${referralStatusBadge(r.status)}`}>{referralStatusLabel(r.status)}</span>
                        <IconChevron className="h-3.5 w-3.5 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {canAuthor ? <div className="mt-3"><NewReferralButton patientId={patient.id} targets={refTargets} /></div> : null}
          </div>

          <div className="card card-pad">
            <h2 className="text-sm font-semibold text-ink">Resumo</h2>
            <dl className="mt-2 space-y-1.5 text-sm">
              <div className="flex justify-between gap-2">
                <dt className="text-faint">Último atendimento</dt>
                <dd className="text-ink">{lastVisit ? lastVisit.startsAt.toLocaleDateString("pt-BR") : "—"}</dd>
              </div>
              <div className="flex justify-between gap-2">
                <dt className="text-faint">Próxima consulta</dt>
                <dd className="text-ink">
                  {nextAppt ? `${nextAppt.startsAt.toLocaleDateString("pt-BR")} · ${nextAppt.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}` : "—"}
                </dd>
              </div>
            </dl>
          </div>

          {canAuthor ? (
            <div className="card card-pad">
              <h2 className="text-sm font-semibold text-ink">Cabeçalho de segurança</h2>
              <p className="mt-0.5 text-xs text-muted">Alergias e risco aparecem no topo do prontuário e para o balcão.</p>
              <SafetyForm
                patientId={patient.id}
                allergies={patient.allergies}
                riskFlags={patient.riskFlags}
                sex={patient.sex}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
