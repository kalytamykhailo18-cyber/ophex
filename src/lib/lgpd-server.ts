import "server-only";
import { and, asc, desc, eq, ilike } from "drizzle-orm";
import { db } from "@/db";
import {
  patients,
  clinics,
  appointments,
  encounters,
  payments,
  prescriptions,
  examRequests,
  procedures,
  documents,
  referrals,
  problems,
  medications,
  waConversations,
  contactEvents,
  retentionPolicies,
  dentalEntries,
  sessionPackages,
  clinicalDocuments,
  tissGuides,
} from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import { RETENTION_TYPES, effectiveMonths } from "@/lib/lgpd";
import type { CurrentUser } from "@/lib/auth";

// Políticas de retenção da empresa cruzadas com o catálogo e o piso legal.
export async function getRetentionPolicies(user: CurrentUser) {
  const rows = await db
    .select({ dataType: retentionPolicies.dataType, months: retentionPolicies.months })
    .from(retentionPolicies)
    .where(eq(retentionPolicies.companyId, user.companyId));
  const byType = new Map(rows.map((r) => [r.dataType, r.months]));
  return RETENTION_TYPES.map((t) => {
    const stored = byType.has(t.key) ? byType.get(t.key)! : null;
    return { type: t, stored, months: effectiveMonths(t, stored), configured: stored !== null };
  });
}

// Localiza o contato no escopo do usuário (sem vazar outra clínica/empresa).
export async function findScopedPatient(user: CurrentUser, patientId: string) {
  const rows = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      email: patients.email,
      document: patients.document,
      consentStatus: patients.consentStatus,
      consentPurpose: patients.consentPurpose,
      consentAt: patients.consentAt,
      lgpdStatus: patients.lgpdStatus,
      anonymizedAt: patients.anonymizedAt,
      clinicName: clinics.name,
      createdAt: patients.createdAt,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(eq(patients.id, patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0] ?? null;
}

// Busca de contatos por nome/telefone/e-mail para localizar o titular do pedido.
export async function searchPatients(user: CurrentUser, q: string) {
  const term = `%${q.trim()}%`;
  return db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      consentStatus: patients.consentStatus,
      lgpdStatus: patients.lgpdStatus,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(ilike(patients.name, term), tenantFilter(user, patients.companyId, patients.clinicId)))
    .orderBy(asc(patients.name))
    .limit(25);
}

// Histórico de consentimento: os eventos de linha do tempo que falam de
// consentimento LGPD (registro/retirada), do mais recente ao mais antigo.
export async function getConsentHistory(user: CurrentUser, patientId: string) {
  return db
    .select({ id: contactEvents.id, actorName: contactEvents.actorName, detail: contactEvents.detail, createdAt: contactEvents.createdAt })
    .from(contactEvents)
    .where(
      and(
        eq(contactEvents.patientId, patientId),
        eq(contactEvents.companyId, user.companyId),
        ilike(contactEvents.detail, "%onsentimento%"),
      ),
    )
    .orderBy(desc(contactEvents.createdAt))
    .limit(50);
}

export type SubjectExport = {
  generatedAt: string;
  contact: Record<string, unknown>;
  counts: Record<string, number>;
  appointments: unknown[];
  encounters: unknown[];
  payments: unknown[];
  prescriptions: unknown[];
  exams: unknown[];
  procedures: unknown[];
  documents: unknown[];
  referrals: unknown[];
  problems: unknown[];
  medications: unknown[];
  conversations: unknown[];
  timeline: unknown[];
  dentalEntries: unknown[];
  sessionPackages: unknown[];
  clinicalDocuments: unknown[];
  tissGuides: unknown[];
};

// Reúne tudo o que a clínica guarda sobre um titular, em um objeto estruturado
// pronto para exportar (spec 14.14). Só o que estiver no escopo do usuário.
export async function assembleSubjectData(user: CurrentUser, patientId: string): Promise<SubjectExport | null> {
  const p = await findScopedPatient(user, patientId);
  if (!p) return null;

  const [appts, recs, pays, rxs, exams, procs, docs, refs, probs, meds, convs, tline, dents, packs, cdocs, guides] = await Promise.all([
    db.select({ startsAt: appointments.startsAt, status: appointments.status, reason: appointments.reason })
      .from(appointments).where(and(eq(appointments.patientId, patientId), tenantFilter(user, appointments.companyId, appointments.clinicId))).orderBy(desc(appointments.startsAt)),
    db.select({ happenedAt: encounters.happenedAt, complaint: encounters.complaint, diagnosis: encounters.diagnosis, notes: encounters.notes })
      .from(encounters).where(and(eq(encounters.patientId, patientId), tenantFilter(user, encounters.companyId, encounters.clinicId))).orderBy(desc(encounters.happenedAt)),
    db.select({ description: payments.description, amountCents: payments.amountCents, status: payments.status, dueDate: payments.dueDate, createdAt: payments.createdAt })
      .from(payments).where(and(eq(payments.patientId, patientId), tenantFilter(user, payments.companyId, payments.clinicId))).orderBy(desc(payments.createdAt)),
    db.select({ status: prescriptions.status, controlled: prescriptions.controlled, notes: prescriptions.notes, signedAt: prescriptions.signedAt })
      .from(prescriptions).where(and(eq(prescriptions.patientId, patientId), tenantFilter(user, prescriptions.companyId, prescriptions.clinicId))).orderBy(desc(prescriptions.createdAt)),
    db.select({ status: examRequests.status, indication: examRequests.indication, abnormal: examRequests.abnormal, createdAt: examRequests.createdAt })
      .from(examRequests).where(and(eq(examRequests.patientId, patientId), tenantFilter(user, examRequests.companyId, examRequests.clinicId))).orderBy(desc(examRequests.createdAt)),
    db.select({ name: procedures.name, performedAt: procedures.performedAt, consentAttached: procedures.consentAttached })
      .from(procedures).where(and(eq(procedures.patientId, patientId), tenantFilter(user, procedures.companyId, procedures.clinicId))).orderBy(desc(procedures.performedAt)),
    db.select({ fileName: documents.fileName, category: documents.category, createdAt: documents.createdAt })
      .from(documents).where(and(eq(documents.patientId, patientId), tenantFilter(user, documents.companyId, documents.clinicId))).orderBy(desc(documents.createdAt)),
    db.select({ type: referrals.type, specialty: referrals.specialty, status: referrals.status, createdAt: referrals.createdAt })
      .from(referrals).where(and(eq(referrals.patientId, patientId), tenantFilter(user, referrals.companyId, referrals.clinicId))).orderBy(desc(referrals.createdAt)),
    db.select({ label: problems.label, status: problems.status, onsetDate: problems.onsetDate })
      .from(problems).where(and(eq(problems.patientId, patientId), tenantFilter(user, problems.companyId, problems.clinicId))).orderBy(desc(problems.createdAt)),
    db.select({ name: medications.name, dose: medications.dose, frequency: medications.frequency, status: medications.status })
      .from(medications).where(and(eq(medications.patientId, patientId), tenantFilter(user, medications.companyId, medications.clinicId))).orderBy(desc(medications.createdAt)),
    db.select({ contactName: waConversations.contactName, phone: waConversations.phone, lastMessageAt: waConversations.lastMessageAt })
      .from(waConversations).where(and(eq(waConversations.patientId, patientId), tenantFilter(user, waConversations.companyId, waConversations.clinicId))).orderBy(desc(waConversations.lastMessageAt)),
    db.select({ actorName: contactEvents.actorName, kind: contactEvents.kind, detail: contactEvents.detail, createdAt: contactEvents.createdAt })
      .from(contactEvents).where(and(eq(contactEvents.patientId, patientId), eq(contactEvents.companyId, user.companyId))).orderBy(desc(contactEvents.createdAt)),
    db.select({ tooth: dentalEntries.tooth, condition: dentalEntries.condition, surface: dentalEntries.surface, note: dentalEntries.note, createdAt: dentalEntries.createdAt })
      .from(dentalEntries).where(and(eq(dentalEntries.patientId, patientId), tenantFilter(user, dentalEntries.companyId, dentalEntries.clinicId))).orderBy(desc(dentalEntries.createdAt)),
    db.select({ name: sessionPackages.name, totalSessions: sessionPackages.totalSessions, usedSessions: sessionPackages.usedSessions, status: sessionPackages.status, createdAt: sessionPackages.createdAt })
      .from(sessionPackages).where(and(eq(sessionPackages.patientId, patientId), tenantFilter(user, sessionPackages.companyId, sessionPackages.clinicId))).orderBy(desc(sessionPackages.createdAt)),
    db.select({ kind: clinicalDocuments.kind, title: clinicalDocuments.title, status: clinicalDocuments.status, signedAt: clinicalDocuments.signedAt, createdAt: clinicalDocuments.createdAt })
      .from(clinicalDocuments).where(and(eq(clinicalDocuments.patientId, patientId), tenantFilter(user, clinicalDocuments.companyId, clinicalDocuments.clinicId))).orderBy(desc(clinicalDocuments.createdAt)),
    db.select({ number: tissGuides.number, guideType: tissGuides.guideType, insurerName: tissGuides.insurerName, planName: tissGuides.planName, totalCents: tissGuides.totalCents, status: tissGuides.status, createdAt: tissGuides.createdAt })
      .from(tissGuides).where(and(eq(tissGuides.patientId, patientId), tenantFilter(user, tissGuides.companyId, tissGuides.clinicId))).orderBy(desc(tissGuides.createdAt)),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    contact: {
      nome: p.name,
      telefone: p.phone,
      email: p.email,
      documento: p.document,
      clinica: p.clinicName,
      consentimento: p.consentStatus,
      finalidadeConsentimento: p.consentPurpose,
      consentimentoEm: p.consentAt ? p.consentAt.toISOString() : null,
      estadoLgpd: p.lgpdStatus,
      cadastradoEm: p.createdAt.toISOString(),
    },
    counts: {
      consultas: appts.length,
      atendimentos: recs.length,
      cobrancas: pays.length,
      prescricoes: rxs.length,
      exames: exams.length,
      procedimentos: procs.length,
      documentos: docs.length,
      encaminhamentos: refs.length,
      problemas: probs.length,
      medicacoes: meds.length,
      conversas: convs.length,
      eventos: tline.length,
      odontograma: dents.length,
      pacotes: packs.length,
      documentosClinicos: cdocs.length,
      guiasTiss: guides.length,
    },
    appointments: appts,
    encounters: recs,
    payments: pays,
    prescriptions: rxs,
    exams,
    procedures: procs,
    documents: docs,
    referrals: refs,
    problems: probs,
    medications: meds,
    conversations: convs,
    timeline: tline,
    dentalEntries: dents,
    sessionPackages: packs,
    clinicalDocuments: cdocs,
    tissGuides: guides,
  };
}
