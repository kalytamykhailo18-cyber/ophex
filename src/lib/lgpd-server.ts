import "server-only";
import { and, asc, desc, eq, ilike, inArray } from "drizzle-orm";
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
  waMessages,
  contactEvents,
  retentionPolicies,
  dentalEntries,
  sessionPackages,
  clinicalDocuments,
  tissGuides,
  campaigns,
  campaignRecipients,
  appointmentWaitlist,
  encounterAiDrafts,
  patientTags,
  tags,
  metaCapiEvents,
  tasks,
  aiConversations,
  aiConversationTurns,
} from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import { likeContains } from "@/lib/sql-like";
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
      birthDate: patients.birthDate,
      allergies: patients.allergies,
      insuranceName: patients.insuranceName,
      insuranceCardNumber: patients.insuranceCardNumber,
      insuranceHolderName: patients.insuranceHolderName,
      responsibleName: patients.responsibleName,
      responsiblePhone: patients.responsiblePhone,
      source: patients.source,
      customValues: patients.customValues,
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
  const term = likeContains(q.trim());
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
  messages: unknown[];
  timeline: unknown[];
  dentalEntries: unknown[];
  sessionPackages: unknown[];
  clinicalDocuments: unknown[];
  tissGuides: unknown[];
  campaigns: unknown[];
  waitlist: unknown[];
  aiDrafts: unknown[];
  tags: unknown[];
  capiEvents: unknown[];
  tasks: unknown[];
  aiConversationTurns: unknown[];
};

// Reúne tudo o que a clínica guarda sobre um titular, em um objeto estruturado
// pronto para exportar (spec 14.14). Só o que estiver no escopo do usuário.
export async function assembleSubjectData(user: CurrentUser, patientId: string): Promise<SubjectExport | null> {
  const p = await findScopedPatient(user, patientId);
  if (!p) return null;

  const [appts, recs, pays, rxs, exams, procs, docs, refs, probs, meds, convs, msgs, tline, dents, packs, cdocs, guides, camps, waits, aidrafts, ptags, capi, tsks, aiturns] = await Promise.all([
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
    // Teor das mensagens trocadas (direito de acesso, Art. 18): a anonimização
    // trata waMessages.body como dado pessoal do titular (limpa o corpo), então o
    // acesso precisa REVELAR o conteúdo — simetria igual à de campaignRecipients
    // acima. Sem isto, a exportação dava só o cabeçalho da conversa, não o que foi
    // dito. Escopado pelas conversas do próprio titular (que já são tenant-scoped).
    db.select({ direcao: waMessages.direction, tipo: waMessages.kind, texto: waMessages.body, status: waMessages.status, em: waMessages.createdAt })
      .from(waMessages)
      .where(and(
        eq(waMessages.companyId, user.companyId),
        inArray(waMessages.conversationId, db.select({ id: waConversations.id }).from(waConversations).where(and(eq(waConversations.patientId, patientId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))),
      ))
      .orderBy(asc(waMessages.createdAt)),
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
    // Comunicações de marketing enviadas ao titular (acesso, spec 14.14): a
    // anonimização já trata campaignRecipients.toAddress como dado pessoal do
    // titular, então o acesso precisa revelar o que foi enviado — nome/canal da
    // campanha, o endereço usado (telefone/e-mail), o estado e as datas.
    db.select({ campanha: campaigns.name, canal: campaigns.channel, enderecoEnvio: campaignRecipients.toAddress, status: campaignRecipients.status, enviadoEm: campaignRecipients.sentAt, respondidoEm: campaignRecipients.repliedAt, createdAt: campaignRecipients.createdAt })
      .from(campaignRecipients)
      .innerJoin(campaigns, eq(campaignRecipients.campaignId, campaigns.id))
      .where(and(eq(campaignRecipients.patientId, patientId), eq(campaignRecipients.companyId, user.companyId))).orderBy(desc(campaignRecipients.createdAt)),
    // Lista de espera (acesso ⇄ anonimização, mesma simetria do Art. 18 acima): a
    // anonimização trata preference/note da waitlist como dado pessoal do titular
    // (as limpa em anonymizePatient), então o acesso precisa REVELAR o que estava
    // lá — a preferência de horário e a observação, além do estado e das datas.
    db.select({ preferencia: appointmentWaitlist.preference, observacao: appointmentWaitlist.note, status: appointmentWaitlist.status, criadoEm: appointmentWaitlist.createdAt, resolvidoEm: appointmentWaitlist.resolvedAt })
      .from(appointmentWaitlist).where(and(eq(appointmentWaitlist.patientId, patientId), tenantFilter(user, appointmentWaitlist.companyId, appointmentWaitlist.clinicId))).orderBy(desc(appointmentWaitlist.createdAt)),
    // Rascunhos de IA da consulta (acesso, Art. 18): são dados clínicos PESSOAIS do
    // titular — a transcrição da própria consulta e o rascunho SOAP (subjetivo/
    // objetivo/avaliação/plano) gerado por IA. A exportação já traz os atendimentos
    // (encounters: queixa/diagnóstico/notas); por coerência, o conteúdo clínico
    // assistido por IA sobre o titular também precisa sair. Metadados internos
    // (modelo, flag) ficam de fora — só o conteúdo que é dado pessoal do titular.
    db.select({ fonte: encounterAiDrafts.source, transcricao: encounterAiDrafts.transcript, subjetivo: encounterAiDrafts.draftSubjective, objetivo: encounterAiDrafts.draftObjective, avaliacao: encounterAiDrafts.draftAssessment, plano: encounterAiDrafts.draftPlan, status: encounterAiDrafts.status, criadoEm: encounterAiDrafts.createdAt })
      .from(encounterAiDrafts).where(and(eq(encounterAiDrafts.patientId, patientId), tenantFilter(user, encounterAiDrafts.companyId, encounterAiDrafts.clinicId))).orderBy(desc(encounterAiDrafts.createdAt)),
    // Etiquetas aplicadas ao titular (acesso, Art. 18): a associação paciente↔tag
    // é dado pessoal — uma categorização sobre o titular que pode revelar situação
    // de saúde/financeira ("gestante", "inadimplente"). O rótulo em si vive em tags,
    // então juntamos para trazer o NOME, não só o id. Escopado por patientId +
    // companyId (o titular já foi verificado por findScopedPatient no topo).
    db.select({ etiqueta: tags.name, cor: tags.color, aplicadaEm: patientTags.createdAt })
      .from(patientTags)
      .innerJoin(tags, eq(tags.id, patientTags.tagId))
      .where(and(eq(patientTags.patientId, patientId), eq(patientTags.companyId, user.companyId))).orderBy(desc(patientTags.createdAt)),
    // Eventos de conversão enviados à Meta sobre o titular (acesso, Art. 18): a
    // associação paciente↔evento CAPI é dado pessoal — registra que uma conversão
    // (Lead/Schedule/Purchase, com valor) foi atribuída e enviada à Meta sobre o
    // titular, ou pulada por consentimento retirado. Mesma classe de campanhas/
    // marketing acima. Metadados internos (sourceId) ficam de fora. Escopado por
    // patientId + companyId (o titular já foi verificado por findScopedPatient).
    db.select({ evento: metaCapiEvents.eventName, valorCentavos: metaCapiEvents.valueCents, status: metaCapiEvents.status, motivoPulo: metaCapiEvents.skipReason, origem: metaCapiEvents.sourceType, criadoEm: metaCapiEvents.createdAt, enviadoEm: metaCapiEvents.sentAt })
      .from(metaCapiEvents)
      .where(and(eq(metaCapiEvents.patientId, patientId), eq(metaCapiEvents.companyId, user.companyId))).orderBy(desc(metaCapiEvents.createdAt)),
    // Tarefas vinculadas ao titular (acesso ⇄ anonimização, Art. 18): a
    // anonimização trata o título/descrição das tasks ligadas ao contato como dado
    // pessoal (doCreateTask grava "Acompanhar <nome>" e detalhes; anonymizePatient
    // as higieniza, INC546), então o acesso precisa REVELAR o que estava lá — o
    // título, a descrição, o tipo/estado/prioridade, o prazo e as datas. Ligadas por
    // linkContactId (como a anonimização). A linha operacional é mantida no sistema;
    // aqui ela é entregue ao titular como dado pessoal dele.
    db.select({ titulo: tasks.title, descricao: tasks.description, tipo: tasks.type, status: tasks.status, prioridade: tasks.priority, prazo: tasks.dueAt, concluidoEm: tasks.completedAt, criadoEm: tasks.createdAt })
      .from(tasks).where(and(eq(tasks.linkContactId, patientId), tenantFilter(user, tasks.companyId, tasks.clinicId))).orderBy(desc(tasks.createdAt)),
    // Diálogo das conversas atendidas pela IA (acesso ⇄ anonimização, Art. 18): a
    // anonimização trata aiConversationTurns.text como dado pessoal do titular (o
    // limpa em anonymizePatient), então o acesso precisa REVELAR o que foi dito —
    // o turno a turno do atendimento por IA (papel + texto), com o agente e a
    // ordem. É store distinto do waMessages (inclui turnos do simulador/sandbox e
    // a resposta elaborada pela IA, não só o que foi enviado). Ligado pelo MESMO
    // caminho da anonimização: conversas de IA das waConversations do titular. A
    // anotação interna de NLU (annotation) fica de fora — metadado, não dado do
    // titular (mesma regra do encounterAiDrafts, que omite modelo/flag).
    db.select({ agente: aiConversations.agentName, papel: aiConversationTurns.role, texto: aiConversationTurns.text, ordem: aiConversationTurns.position, em: aiConversationTurns.createdAt })
      .from(aiConversationTurns)
      .innerJoin(aiConversations, eq(aiConversationTurns.conversationId, aiConversations.id))
      .where(and(
        eq(aiConversationTurns.companyId, user.companyId),
        inArray(
          aiConversations.waConversationId,
          db.select({ id: waConversations.id }).from(waConversations).where(and(eq(waConversations.patientId, patientId), tenantFilter(user, waConversations.companyId, waConversations.clinicId))),
        ),
      ))
      .orderBy(asc(aiConversationTurns.createdAt)),
  ]);

  return {
    generatedAt: new Date().toISOString(),
    contact: {
      nome: p.name,
      telefone: p.phone,
      email: p.email,
      documento: p.document,
      // Direito de acesso (LGPD Art. 18): a exportação precisa trazer TODOS os
      // dados pessoais do titular no cadastro, não só nome/contato. Sem estes, a
      // nascença, o convênio (nome/carteirinha/titular), o responsável, a origem e
      // os campos personalizados ficavam de fora da exportação do próprio titular.
      dataNascimento: p.birthDate ?? null,
      alergias: p.allergies,
      convenio: p.insuranceName,
      carteirinhaConvenio: p.insuranceCardNumber,
      titularConvenio: p.insuranceHolderName,
      responsavel: p.responsibleName,
      telefoneResponsavel: p.responsiblePhone,
      origem: p.source,
      camposPersonalizados: p.customValues ?? null,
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
      mensagens: msgs.length,
      eventos: tline.length,
      odontograma: dents.length,
      pacotes: packs.length,
      documentosClinicos: cdocs.length,
      guiasTiss: guides.length,
      campanhas: camps.length,
      listaEspera: waits.length,
      rascunhosIa: aidrafts.length,
      etiquetas: ptags.length,
      eventosConversao: capi.length,
      tarefas: tsks.length,
      turnosConversaIa: aiturns.length,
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
    messages: msgs,
    timeline: tline,
    dentalEntries: dents,
    sessionPackages: packs,
    clinicalDocuments: cdocs,
    tissGuides: guides,
    campaigns: camps,
    waitlist: waits,
    aiDrafts: aidrafts,
    tags: ptags,
    capiEvents: capi,
    tasks: tsks,
    aiConversationTurns: aiturns,
  };
}
