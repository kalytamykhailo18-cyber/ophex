import Link from "next/link";
import type { ReactNode } from "react";
import { and, count, desc, eq, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { patients, appointments, encounters, payments, waConversations } from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import { saoPauloWallNow } from "@/lib/tz";
import type { CurrentUser } from "@/lib/auth";
import { apptStatusLabel, apptStatusBadge } from "@/lib/stages";
import { formatPhone, brl } from "@/lib/format";
import { AR_OPEN_STATUSES } from "@/lib/books";
import { buildTimeline } from "@/lib/timeline";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { setPatientCustomValues } from "@/lib/actions/custom-fields";
import { listInsurers, listPlans } from "@/lib/insurers-server";
import { setPatientInsurance } from "@/lib/actions/insurers";
import { archivePatient, restorePatient } from "@/lib/actions/patients";
import { onlyDigits } from "@/lib/client-validators";
import { SubmitButton } from "@/components/ui/SubmitButton";
import MergePanel from "@/components/MergePanel";
import ContactTimeline from "@/components/ContactTimeline";
import PatientDetailsForm from "@/components/PatientDetailsForm";
import CustomFieldsCard from "@/components/CustomFieldsCard";
import { IconChevron, IconActivity, IconCalendar, IconMessage, IconUsers } from "@/components/icons";

// Seções do Contato 360 que fazem leituras próprias no backend. Cada uma é um
// server component assíncrono, renderizado dentro de um <Suspense> + fronteira
// de erro na página, para carregar de forma independente (spec §134): uma seção
// lenta mostra o próprio esqueleto e uma que falha não derruba o resto.

const PAY_LIMIT = 50;

// Saldo "em aberto" do paciente: soma do saldo restante (valor - recebido) de TODA
// cobrança ainda aberta — não só "pending". Antes contava só status='pending' pelo
// valor BRUTO, então enviar o link (pending→sent) zerava o em aberto do paciente e
// um pagamento parcial não abatia o saldo. Mesma definição canônica do resto do
// financeiro (AR_OPEN_STATUSES / lista status=open / relatório).
const openBalanceExpr = () =>
  sql<number>`coalesce(sum(${payments.amountCents} - ${payments.amountPaidCents}) filter (where ${payments.status} in (${sql.join(
    AR_OPEN_STATUSES.map((s) => sql`${s}`),
    sql`, `,
  )})), 0)::int`;

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}
const shortDate = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });
const payBadge: Record<string, string> = { pending: "badge-warn", paid: "badge-success", canceled: "badge-danger" };
const payLabel: Record<string, string> = { pending: "Pendente", paid: "Pago", canceled: "Cancelado" };

// --- Resumo rápido: próxima consulta, último atendimento e (se permitido) totais.
export async function QuickSummary({ user, patientId, showFinancial }: { user: CurrentUser; patientId: string; showFinancial: boolean }) {
  // startsAt é flutuante (hora de parede de SP): compara-se "próxima/última"
  // contra o agora no mesmo referencial, senão na faixa de 3h o rótulo erra.
  const now = saoPauloWallNow();
  const appts = await db
    .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status })
    .from(appointments)
    .where(and(eq(appointments.patientId, patientId), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .orderBy(desc(appointments.startsAt));
  const upcoming = [...appts].reverse().find((a) => a.startsAt > now && (a.status === "scheduled" || a.status === "confirmed"));
  const lastVisit = appts.find((a) => a.startsAt <= now && a.status === "done");

  let openCents = 0;
  let paidCents = 0;
  if (showFinancial) {
    const [agg] = await db
      .select({
        open: openBalanceExpr(),
        paid: sql<number>`coalesce(sum(${payments.amountCents}) filter (where ${payments.status} = 'paid'), 0)::int`,
      })
      .from(payments)
      .where(and(eq(payments.patientId, patientId), tenantFilter(user, payments.companyId, payments.clinicId)));
    openCents = agg?.open ?? 0;
    paidCents = agg?.paid ?? 0;
  }

  return (
    <div className={`grid grid-cols-2 gap-3 ${showFinancial ? "sm:grid-cols-4" : "sm:grid-cols-2"}`} data-quick-summary>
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
  );
}

// --- Possíveis duplicados: contatos que parecem a MESMA pessoa (tel/e-mail/CPF).
export async function DuplicatesIndicator({
  user,
  patientId,
  patientName,
  phone,
  email,
  document,
}: {
  user: CurrentUser;
  patientId: string;
  patientName: string;
  phone: string | null;
  email: string | null;
  document: string | null;
}) {
  const selfDigits = onlyDigits(phone ?? "");
  const selfEmail = (email ?? "").trim().toLowerCase();
  const selfDoc = onlyDigits(document ?? "");
  const dupOr: SQL[] = [];
  // Telefone casa pelos ÚLTIMOS 8 dígitos, não por igualdade exata: um contato
  // vindo do WhatsApp guarda o número com o código do país (55…) enquanto um
  // digitado à mão costuma vir sem — a mesma pessoa não casaria por igualdade.
  // Mesma convenção do matchPatient do inbox (src/lib/whatsapp/inbound.ts).
  const selfLast8 = selfDigits.slice(-8);
  if (selfDigits.length >= 8) dupOr.push(sql`right(regexp_replace(coalesce(${patients.phone}, ''), '[^0-9]', '', 'g'), 8) = ${selfLast8}`);
  if (selfEmail) dupOr.push(sql`lower(coalesce(${patients.email}, '')) = ${selfEmail}`);
  if (selfDoc.length >= 11) dupOr.push(sql`regexp_replace(coalesce(${patients.document}, ''), '[^0-9]', '', 'g') = ${selfDoc}`);
  if (dupOr.length === 0) return null;

  const dups = await db
    .select({ id: patients.id, name: patients.name })
    .from(patients)
    .where(and(ne(patients.id, patientId), isNull(patients.archivedAt), tenantFilter(user, patients.companyId, patients.clinicId), or(...dupOr)))
    .orderBy(patients.name)
    .limit(10);
  if (dups.length === 0) return null;

  return (
    <div className="mt-3 rounded-xl border border-warn/30 bg-warn-50 px-4 py-3" data-duplicate-indicator>
      <div className="flex items-start gap-2">
        <IconUsers className="mt-0.5 h-5 w-5 shrink-0 text-warn" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-warn">
            {dups.length === 1 ? "Possível duplicado" : `${dups.length} possíveis duplicados`}
          </div>
          <p className="mt-0.5 text-xs text-muted">
            {dups.length === 1 ? "Outro contato" : "Outros contatos"} parece{dups.length === 1 ? "" : "m"} ser a mesma pessoa (mesmo telefone, e-mail ou CPF):{" "}
            <span className="font-medium text-ink">{dups.map((d) => d.name).join(", ")}</span>. Mescle para não manter o histórico dividido.
          </p>
          <div className="mt-2 max-w-md">
            <MergePanel survivorId={patientId} survivorName={patientName} candidates={dups} preselectFirst intro="Mesclar o duplicado neste contato" />
          </div>
        </div>
      </div>
    </div>
  );
}

// --- Aba "Visão geral": a linha do tempo unificada do contato.
export async function OverviewPanel({ user, patientId, canAddNote = true }: { user: CurrentUser; patientId: string; canAddNote?: boolean }) {
  const timeline = await buildTimeline(user, patientId);
  return <ContactTimeline patientId={patientId} items={timeline.items} categories={timeline.categories} canAddNote={canAddNote} />;
}

type DetailsPatient = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  document: string | null;
  birthDate: string | null;
  payerType: "private" | "insurance";
  insuranceName: string | null;
  insurancePlanId: string | null;
  insuranceCardNumber: string | null;
  insuranceCardValidThru: string | null;
  insuranceHolderName: string | null;
  responsibleName: string | null;
  responsiblePhone: string | null;
  consentStatus: "unknown" | "granted" | "withdrawn";
  customValues: Record<string, string> | null;
  archivedAt: Date | null;
  lgpdStatus: "active" | "anonymized";
};

// --- Aba "Dados": ficha, campos personalizados, convênio, pacotes, gerenciar.
export async function DetailsPanel({
  user,
  patient,
  canEditDetails,
  canManageContact,
  isManagement,
  cfErr,
  insErr,
  cfOk,
  insOk,
}: {
  user: CurrentUser;
  patient: DetailsPatient;
  canEditDetails: boolean;
  canManageContact: boolean;
  isManagement: boolean;
  cfErr?: string;
  insErr?: string;
  cfOk?: string;
  insOk?: string;
}) {
  const [customFieldDefs, insurerOpts, planOpts] = await Promise.all([
    listFieldDefs(user, { activeOnly: true, for360: true }),
    listInsurers(user, { activeOnly: true }),
    listPlans(user, { activeOnly: true }),
  ]);
  const mergeCandidates = isManagement
    ? (
        await db
          .select({ id: patients.id, name: patients.name })
          .from(patients)
          .where(and(ne(patients.id, patient.id), isNull(patients.archivedAt), ne(patients.lgpdStatus, "anonymized"), tenantFilter(user, patients.companyId, patients.clinicId)))
          .orderBy(patients.name)
      ).slice(0, 200)
    : [];

  return (
    <div className="space-y-4">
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
        <CustomFieldsCard defs={customFieldDefs} values={patient.customValues ?? {}} canEdit={canEditDetails} action={setPatientCustomValues} hidden={{ name: "patientId", value: patient.id }} err={cfErr} ok={cfOk === "1" ? "Campos personalizados salvos." : undefined} />
      ) : null}

      {/* Convênio (Fase 7 §2.1): operadora, plano e carteirinha do paciente. */}
      <div className="card card-pad space-y-4" data-insurance-card>
        <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Convênio</div>
        {canEditDetails ? (
          <form action={setPatientInsurance} className="space-y-3" data-insurance-form>
            <input type="hidden" name="patientId" value={patient.id} />
            {insErr === "operadora" ? (
              <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger" role="alert" data-insurance-error>
                Para marcar como Convênio, escolha um plano (que define a operadora). Selecione um plano ou volte a Particular.
              </p>
            ) : insErr === "anon" ? (
              <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger" role="alert" data-insurance-error>
                Este contato foi anonimizado (LGPD). Os dados de convênio não podem ser alterados.
              </p>
            ) : insOk === "1" ? (
              <p className="anim-field rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success" role="status" data-insurance-ok>
                Convênio salvo.
              </p>
            ) : null}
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
      <Link href={`/pacientes/${patient.id}/pacotes`} className="group card card-hover card-pad flex items-center justify-between gap-3" data-packages-link>
        <div>
          <div className="text-sm font-semibold text-ink">Pacotes de sessões</div>
          <p className="text-xs text-muted">Sessões contratadas e usadas (ex.: fisioterapia): acompanhe o saldo.</p>
        </div>
        <IconChevron className="h-5 w-5 shrink-0 text-faint transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-brand" />
      </Link>

      {canManageContact ? (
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

          {isManagement && patient.lgpdStatus !== "anonymized" ? (
            <div className="border-t border-line pt-4">
              <MergePanel survivorId={patient.id} survivorName={patient.name} candidates={mergeCandidates} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// --- Aba "Conversas": conversas do inbox vinculadas ao contato.
export async function ConversationsPanel({ user, patientId }: { user: CurrentUser; patientId: string }) {
  const convs = await db
    .select({ id: waConversations.id, contactName: waConversations.contactName, phone: waConversations.phone, platform: waConversations.platform, externalId: waConversations.externalId, lastMessageAt: waConversations.lastMessageAt })
    .from(waConversations)
    .where(and(eq(waConversations.patientId, patientId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
    .orderBy(desc(waConversations.lastMessageAt));

  if (convs.length === 0) {
    return (
      <div className="empty">
        <IconMessage className="mb-2 h-6 w-6 text-faint" />
        <p className="text-sm font-medium text-ink">Nenhuma conversa vinculada</p>
        <p className="text-xs text-muted">As conversas deste contato no inbox aparecem aqui.</p>
      </div>
    );
  }
  return (
    <ul className="space-y-2">
      {convs.map((c) => (
        <li key={c.id}>
          <Link href={`/mensagens?c=${c.id}`} data-conv-platform={c.platform} className="group card card-hover card-pad flex items-center justify-between gap-3">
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
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-faint">
              {c.lastMessageAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}
              <IconChevron className="h-4 w-4 transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-brand" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// --- Aba "Consultas": agendamentos do contato.
export async function AppointmentsPanel({ user, patientId }: { user: CurrentUser; patientId: string }) {
  const appts = await db
    .select({ id: appointments.id, startsAt: appointments.startsAt, status: appointments.status, reason: appointments.reason })
    .from(appointments)
    .where(and(eq(appointments.patientId, patientId), tenantFilter(user, appointments.companyId, appointments.clinicId)))
    .orderBy(desc(appointments.startsAt));

  if (appts.length === 0) {
    return (
      <div className="empty">
        <IconCalendar className="mb-2 h-6 w-6 text-faint" />
        <p className="text-sm font-medium text-ink">Nenhuma consulta</p>
      </div>
    );
  }
  return (
    <ul className="space-y-2">
      {appts.map((a) => (
        <li key={a.id}>
          <Link href={`/agenda/${a.id}`} className="group card card-hover card-pad flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-ink">
                {a.startsAt.toLocaleDateString("pt-BR")} · {a.startsAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
              </div>
              {a.reason ? <div className="mt-0.5 text-xs text-muted">{a.reason}</div> : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <span className={`badge ${apptStatusBadge[a.status]}`}>{apptStatusLabel[a.status]}</span>
              <IconChevron className="h-4 w-4 text-faint transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-brand" />
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// --- Aba "Financeiro": totais + cobranças do contato.
export async function FinancialPanel({ user, patientId }: { user: CurrentUser; patientId: string }) {
  const [pays, aggRes] = await Promise.all([
    db
      .select({ id: payments.id, description: payments.description, amountCents: payments.amountCents, status: payments.status, dueDate: payments.dueDate })
      .from(payments)
      .where(and(eq(payments.patientId, patientId), tenantFilter(user, payments.companyId, payments.clinicId)))
      .orderBy(desc(payments.createdAt))
      .limit(PAY_LIMIT),
    db
      .select({
        open: openBalanceExpr(),
        paid: sql<number>`coalesce(sum(${payments.amountCents}) filter (where ${payments.status} = 'paid'), 0)::int`,
        total: count(),
      })
      .from(payments)
      .where(and(eq(payments.patientId, patientId), tenantFilter(user, payments.companyId, payments.clinicId))),
  ]);
  const agg = aggRes[0];
  const openCents = agg?.open ?? 0;
  const paidCents = agg?.paid ?? 0;
  const payTotal = agg?.total ?? 0;

  return (
    <div>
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
            <li key={p.id} data-pay-row>
              <Link href={`/financeiro/${p.id}`} className="group card card-hover card-pad flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold text-ink">{p.description}</div>
                  <div className="text-xs text-faint">
                    {brl(p.amountCents)}
                    {p.dueDate ? ` · vence ${new Date(p.dueDate).toLocaleDateString("pt-BR")}` : ""}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={`badge ${payBadge[p.status]}`}>{payLabel[p.status]}</span>
                  <IconChevron className="h-4 w-4 text-faint transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-brand" />
                </div>
              </Link>
            </li>
          ))}
          {payTotal > PAY_LIMIT ? (
            <li className="px-1 py-2 text-center text-[11px] text-faint" data-pays-capped>
              Mostrando as {PAY_LIMIT} cobranças mais recentes de {payTotal}. Os totais acima consideram todas.
            </li>
          ) : null}
        </ul>
      )}
    </div>
  );
}

// --- Aba "Clínico": atalho para o prontuário + atendimentos recentes.
export async function ClinicalPanel({ user, patientId, canWriteRecord, EncounterActions }: { user: CurrentUser; patientId: string; canWriteRecord: boolean; EncounterActions: ReactNode }) {
  const recs = await db
    .select({ id: encounters.id, happenedAt: encounters.happenedAt, complaint: encounters.complaint, notes: encounters.notes, diagnosis: encounters.diagnosis })
    .from(encounters)
    .where(and(eq(encounters.patientId, patientId), tenantFilter(user, encounters.companyId, encounters.clinicId)))
    .orderBy(desc(encounters.happenedAt));

  return (
    <div>
      <Link href={`/pacientes/${patientId}/prontuario`} className="group card card-hover card-pad mb-3 flex items-center justify-between gap-3">
        <div>
          <div className="text-sm font-semibold text-ink">Abrir prontuário completo</div>
          <p className="text-xs text-muted">Cabeçalho de segurança, linha do tempo clínica, problemas e medicações.</p>
        </div>
        <IconChevron className="h-5 w-5 shrink-0 text-faint transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-brand" />
      </Link>
      {canWriteRecord ? <div className="mb-3 flex flex-wrap gap-2">{EncounterActions}</div> : null}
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
                {r.happenedAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" })}
              </div>
              {r.complaint ? <div className="mt-1 text-sm font-semibold text-ink">{r.complaint}</div> : null}
              {r.notes ? <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-muted">{r.notes}</p> : null}
              {r.diagnosis ? <div className="mt-2"><span className="badge badge-muted">{r.diagnosis}</span></div> : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
