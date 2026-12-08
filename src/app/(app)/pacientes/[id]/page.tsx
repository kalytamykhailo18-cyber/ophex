import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, appointments, encounters, payments, waConversations } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { waLink } from "@/lib/whatsapp";
import { STAGE_ORDER, stageLabel, stageColor, apptStatusLabel, apptStatusBadge, type Stage } from "@/lib/stages";
import { setPatientStage, archivePatient, restorePatient } from "@/lib/actions/patients";
import MergePanel from "@/components/MergePanel";
import { formatPhone, brl } from "@/lib/format";
import EncounterForm from "@/components/EncounterForm";
import AiConsult from "@/components/AiConsult";
import ContactTimeline from "@/components/ContactTimeline";
import Tabs from "@/components/Tabs";
import PatientDetailsForm from "@/components/PatientDetailsForm";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { setPatientCustomValues } from "@/lib/actions/custom-fields";
import { formatValue, editValue } from "@/lib/custom-fields";
import { buildTimeline } from "@/lib/timeline";
import { IconChevron, IconPhone, IconActivity, IconCalendar, IconMessage, IconHeart } from "@/components/icons";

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
      source: patients.source,
      payerType: patients.payerType,
      insuranceName: patients.insuranceName,
      responsibleName: patients.responsibleName,
      responsiblePhone: patients.responsiblePhone,
      consentStatus: patients.consentStatus,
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
      .orderBy(desc(payments.createdAt)),
  ]);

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
        .select({ id: waConversations.id, contactName: waConversations.contactName, phone: waConversations.phone, lastMessageAt: waConversations.lastMessageAt })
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
  const openCents = pays.filter((p) => p.status === "pending").reduce((s, p) => s + p.amountCents, 0);
  const paidCents = pays.filter((p) => p.status === "paid").reduce((s, p) => s + p.amountCents, 0);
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
        <CustomFieldsCard defs={customFieldDefs} values={patient.customValues ?? {}} canEdit={canEditDetails} patientId={patient.id} err={cfErr} />
      ) : null}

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
                <button type="submit" className="btn btn-sm btn-primary">Restaurar</button>
              </form>
            ) : (
              <form action={archivePatient}>
                <input type="hidden" name="id" value={patient.id} />
                <button type="submit" className="btn btn-sm btn-outline">Arquivar</button>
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
                <Link href={`/mensagens?c=${c.id}`} className="card card-pad flex items-center justify-between gap-3 hover:border-brand-100">
                  <div className="flex items-center gap-3">
                    <span className="avatar">{initials(c.contactName)}</span>
                    <div>
                      <div className="text-sm font-semibold text-ink">{c.contactName}</div>
                      <div className="text-xs text-faint">{formatPhone(c.phone)}</div>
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
        <div className="mb-3 grid grid-cols-2 gap-3">
          <div className="card card-pad">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Em aberto</div>
            <div className={`mt-1 text-sm font-semibold ${openCents > 0 ? "text-warn" : "text-ink"}`}>{brl(openCents)}</div>
          </div>
          <div className="card card-pad">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Total pago</div>
            <div className="mt-1 text-sm font-semibold text-success">{brl(paidCents)}</div>
          </div>
        </div>
        {pays.length === 0 ? (
          <div className="empty">
            <p className="text-sm font-medium text-ink">Nenhuma cobrança</p>
          </div>
        ) : (
          <ul className="space-y-2">
            {pays.map((p) => (
              <li key={p.id} className="card card-pad flex items-center justify-between gap-3">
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
      <Link href="/pacientes" className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand">
        <IconChevron className="h-4 w-4 rotate-180" /> Pacientes
      </Link>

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

      {patient.archivedAt ? (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warn-100 bg-warn-50 px-4 py-2.5">
          <span className="text-sm font-medium text-warn">Contato arquivado — oculto das listas ativas.</span>
          {canEditDetails ? (
            <form action={restorePatient}>
              <input type="hidden" name="id" value={patient.id} />
              <button type="submit" className="btn btn-sm btn-outline">Restaurar</button>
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
            <span className={`badge ${stageColor[patient.stage as Stage]}`}>{stageLabel[patient.stage as Stage]}</span>
            {wa ? (
              <a href={wa} target="_blank" rel="noopener noreferrer" className="btn btn-sm btn-wa"><IconPhone className="h-4 w-4" /> WhatsApp</a>
            ) : null}
          </div>
        </div>

        <form action={setPatientStage} className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
          <input type="hidden" name="id" value={patient.id} />
          <label className="text-xs font-medium text-muted">Etapa no funil</label>
          <select name="stage" defaultValue={patient.stage} className="select max-w-[200px] py-2">
            {STAGE_ORDER.map((s) => (
              <option key={s} value={s}>{stageLabel[s]}</option>
            ))}
          </select>
          <button type="submit" className="btn btn-sm btn-outline">Atualizar</button>
        </form>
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

// Campos personalizados do contato (spec 14.4): exibe e, para quem edita, grava
// os valores definidos em Configurações › Campos personalizados.
function CustomFieldsCard({
  defs,
  values,
  canEdit,
  patientId,
  err,
}: {
  defs: import("@/db/schema").CustomField[];
  values: Record<string, string>;
  canEdit: boolean;
  patientId: string;
  err?: string;
}) {
  if (!canEdit) {
    return (
      <div className="card card-pad space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Campos personalizados</div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          {defs.map((f) => (
            <div key={f.id}>
              <dt className="text-xs text-faint">{f.label}</dt>
              <dd className="text-ink">{formatValue(f, values[f.key])}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
  return (
    <form action={setPatientCustomValues} className="card card-pad space-y-3">
      <input type="hidden" name="patientId" value={patientId} />
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Campos personalizados</div>
      {err ? <div className="rounded-lg bg-red-50 p-2 text-sm text-red-800">{err}</div> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {defs.map((f) => {
          const name = `cf_${f.key}`;
          const cur = editValue(f, values[f.key]);
          return (
            <label key={f.id} className="block text-sm">
              <span className="mb-1 block text-xs font-medium text-faint">{f.label}{f.required ? " *" : ""}</span>
              {f.type === "select" ? (
                <select name={name} defaultValue={cur} className="input input-sm w-full" required={f.required}>
                  <option value="">—</option>
                  {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input
                  name={name}
                  defaultValue={cur}
                  required={f.required}
                  type={f.type === "number" || f.type === "currency" ? "number" : f.type === "date" ? "date" : f.type === "phone" ? "tel" : "text"}
                  step={f.type === "currency" ? "0.01" : undefined}
                  className="input input-sm w-full"
                />
              )}
              {f.helpText ? <span className="mt-0.5 block text-[11px] text-faint">{f.helpText}</span> : null}
            </label>
          );
        })}
      </div>
      <button type="submit" className="btn btn-sm btn-primary">Salvar campos</button>
    </form>
  );
}
