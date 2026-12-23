import "dotenv/config";
import bcrypt from "bcryptjs";
import { eq } from "drizzle-orm";
import { db } from "./index";
import { DEFAULT_SYSTEM_STAGES } from "../lib/pipelines";
import {
  companies,
  clinics,
  users,
  teams,
  teamMembers,
  patients,
  appointments,
  encounters,
  encounterDiagnoses,
  encounterAddenda,
  prescriptions,
  prescriptionItems,
  examRequests,
  examItems,
  examResults,
  problems,
  medications,
  procedures,
  procedureMaterials,
  stockItems,
  stockMovements,
  pipelines,
  pipelineStages,
  dashboardLayouts,
  quickReplies,
  integrations,
  notificationPrefs,
  retentionPolicies,
  subscriptions,
  invoices,
  platformOperators,
  platformAuditLogs,
  platformSupportNotes,
  platformPlans,
  platformAnnouncements,
  featureFlags,
  platformMigrations,
  platformDataOps,
  documents,
  referrals,
  clinicalTemplates,
  clinicalFavorites,
  waConversations,
  waMessages,
  whatsappChannels,
  whatsappTemplates,
  assignmentSettings,
  payments,
  automations,
  tasks,
  taskChecklist,
  taskWatchers,
  taskActivity,
  knowledgeCollections,
  knowledgeSources,
  aiUsageEvents,
  aiConversations,
  aiConversationTurns,
  automationRuns,
  automationVersions,
  reminderRules,
  availabilityRules,
  services,
  serviceProfessionals,
  savedReports,
  reportSchedules,
  customFields,
  tags,
  patientTags,
  rooms,
  dentalEntries,
  sessionPackages,
  sessionPackageUses,
  clinicHolidays,
  roles,
  metaCapiEvents,
  notifications,
  insurers,
  insurancePlans,
  tissGuides,
  tissGuideItems,
  tissBatches,
  prescriptionTemplates,
  documentTemplates,
  clinicalDocuments,
  timeBlocks,
  segments,
  campaigns,
  campaignRecipients,
  waConversationNotes,
  waConversationTags,
  payables,
  settlements,
  paymentEvents,
  taskComments,
  auditLogs,
  contactEvents,
  reportPreferences,
} from "./schema";

// Formata uma data como 'YYYY-MM-DD' para colunas date.
function isoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

async function main() {
  console.log("Limpando dados antigos...");
  await db.delete(waMessages);
  await db.delete(waConversations);
  await db.delete(whatsappChannels);
  await db.delete(assignmentSettings);
  await db.delete(payments);
  await db.delete(automations);
  await db.delete(availabilityRules);
  await db.delete(clinicalFavorites);
  await db.delete(clinicalTemplates);
  await db.delete(referrals);
  await db.delete(documents);
  await db.delete(procedureMaterials);
  await db.delete(procedures);
  await db.delete(stockMovements);
  await db.delete(stockItems);
  await db.delete(problems);
  await db.delete(medications);
  await db.delete(prescriptionItems);
  await db.delete(prescriptions);
  await db.delete(examResults);
  await db.delete(examItems);
  await db.delete(examRequests);
  await db.delete(encounterDiagnoses);
  await db.delete(encounterAddenda);
  await db.delete(encounters);
  await db.delete(appointments);
  await db.delete(patients);
  await db.delete(pipelineStages);
  await db.delete(pipelines);
  await db.delete(dashboardLayouts);
  await db.delete(reportPreferences);
  await db.delete(quickReplies);
  await db.delete(integrations);
  await db.delete(notificationPrefs);
  await db.delete(retentionPolicies);
  await db.delete(platformAuditLogs);
  await db.delete(platformSupportNotes);
  await db.delete(platformAnnouncements);
  await db.delete(featureFlags);
  await db.delete(platformDataOps);
  await db.delete(platformMigrations);
  await db.delete(platformOperators);
  await db.delete(platformPlans);
  await db.delete(users);
  await db.delete(clinics);
  await db.delete(companies);

  const pass = await bcrypt.hash("demo1234", 10);

  // Empresa principal com duas clínicas.
  const [demo] = await db
    .insert(companies)
    .values({
      name: "Clínica Demo",
      specialty: "ortopedia",
      onboardingStep: 6,
      onboardingCompletedAt: new Date(),
    })
    .returning();

  const [centro, shopping] = await db
    .insert(clinics)
    .values([
      {
        companyId: demo.id,
        name: "Unidade Centro",
        // Perfil preenchido (spec 14.1), para a prévia e as páginas públicas.
        brandColor: "#2563eb",
        addressText: "Av. Central, 1000, Setor Central, Goiânia-GO",
        phone: "(62) 3200-0000",
        email: "contato@clinicademo.com.br",
        website: "https://clinicademo.com.br",
        timezone: "America/Sao_Paulo",
        language: "pt-BR",
        businessHours: {
          "1": { closed: false, open: "08:00", close: "18:00", breakStart: "12:00", breakEnd: "13:00" },
          "2": { closed: false, open: "08:00", close: "18:00" },
          "3": { closed: false, open: "08:00", close: "18:00" },
          "4": { closed: false, open: "08:00", close: "18:00" },
          "5": { closed: false, open: "08:00", close: "17:00" },
          "6": { closed: false, open: "08:00", close: "12:00" },
          "0": { closed: true, open: "08:00", close: "18:00" },
        },
        publicBooking: true,
        publicPayment: false,
        publicSlug: "clinica-demo",
        onlineAutoConfirm: false,
      },
      { companyId: demo.id, name: "Unidade Shopping" },
    ])
    .returning();

  const [ownerCentro, , drCentro, secCentro, gerCentro] = await db
    .insert(users)
    .values([
      {
        companyId: demo.id,
        clinicId: null,
        name: "Dono Demo",
        email: "dono@demo.test",
        passwordHash: pass,
        role: "owner",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Admin Centro",
        email: "admin.centro@demo.test",
        passwordHash: pass,
        role: "admin",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Ricardo Alves",
        email: "medico@demo.test",
        passwordHash: pass,
        role: "doctor",
        specialty: "Ortopedia",
        registration: "CRM-GO 12345",
        agendaColor: "#0ea5a4",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Secretária Centro",
        email: "secretaria@demo.test",
        passwordHash: pass,
        role: "secretary",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Gerente Centro",
        email: "gerente@demo.test",
        passwordHash: pass,
        role: "manager",
      },
    ])
    .returning();

  // Equipes / setores do demo (Fase 0). Recepção (secretaria + gerente, para
  // distribuição) e Clínica (médico). Provam o agrupamento de pessoas por setor.
  const [eqRecepcao, eqClinica] = await db
    .insert(teams)
    .values([
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Recepção",
        description: "Atendimento de balcão e triagem do WhatsApp.",
        forDistribution: true,
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Clínica",
        description: "Profissionais que atendem os pacientes.",
        forDistribution: false,
      },
    ])
    .returning();
  await db.insert(teamMembers).values([
    { companyId: demo.id, teamId: eqRecepcao.id, userId: secCentro.id },
    { companyId: demo.id, teamId: eqRecepcao.id, userId: gerCentro.id },
    { companyId: demo.id, teamId: eqClinica.id, userId: drCentro.id },
  ]);

  // Segunda empresa, para provar o isolamento entre inquilinos.
  const [outra] = await db
    .insert(companies)
    .values({
      name: "Outra Empresa",
      specialty: "clinica_geral",
      onboardingStep: 6,
      onboardingCompletedAt: new Date(),
    })
    .returning();
  const [outraClinica] = await db
    .insert(clinics)
    .values({ companyId: outra.id, name: "Unidade Única" })
    .returning();
  await db.insert(users).values({
    companyId: outra.id,
    clinicId: null,
    name: "Dono Outra",
    email: "dono@outra.test",
    passwordHash: pass,
    role: "owner",
  });

  // Os logins de demonstração já "viram" o tour de boas-vindas (§144): o tour é
  // para contas novas de verdade; sem isto ele apareceria para todo login demo
  // e atrapalharia os testes/demonstrações.
  await db.update(users).set({ welcomeTourSeen: true });

  // Funis padrão (spec 14.4). Cada empresa nasce com o funil padrão, cujas etapas
  // de sistema espelham o funil atual (chaves iguais ao que patients.stage guarda).
  for (const company of [demo, outra]) {
    const [pipe] = await db.insert(pipelines).values({ companyId: company.id, name: "Funil padrão", isDefault: true, sortOrder: 0 }).returning({ id: pipelines.id });
    await db.insert(pipelineStages).values(
      DEFAULT_SYSTEM_STAGES.map((s, i) => ({ companyId: company.id, pipelineId: pipe.id, key: s.key, label: s.label, color: s.color, kind: s.kind, sortOrder: i + 1, isSystem: true })),
    );
  }
  // Um segundo funil para a demo, para exercitar múltiplos funis no editor.
  const [posVenda] = await db.insert(pipelines).values({ companyId: demo.id, name: "Pós-venda", sortOrder: 1 }).returning({ id: pipelines.id });
  await db.insert(pipelineStages).values([
    { companyId: demo.id, pipelineId: posVenda.id, key: "retorno_agendado", label: "Retorno agendado", color: "blue", kind: "open", sortOrder: 1 },
    { companyId: demo.id, pipelineId: posVenda.id, key: "concluido", label: "Concluído", color: "emerald", kind: "won", sortOrder: 2 },
  ]);

  // Respostas rápidas (spec 14.9): duas compartilhadas da clínica e uma pessoal.
  await db.insert(quickReplies).values([
    { companyId: demo.id, scope: "shared", ownerId: null, folder: "Saudações", shortcut: "ola", title: "Saudação inicial", body: "Olá {{primeiro_nome}}, aqui é da {{clinica}}. Como posso ajudar?" },
    { companyId: demo.id, scope: "shared", ownerId: null, folder: "Agendamento", shortcut: "lembrete", title: "Lembrete de consulta", body: "{{primeiro_nome}}, lembrando da sua consulta em {{proxima_consulta}}. Posso confirmar?" },
    { companyId: demo.id, scope: "personal", ownerId: secCentro.id, folder: "Geral", shortcut: "obrigado", title: "Agradecimento", body: "Obrigada pelo contato, {{primeiro_nome}}!" },
  ]);

  // Integrações (spec 14.10): estados variados para a tela já nascer realista —
  // WhatsApp aguardando aprovação da Meta, Asaas conectado, Stripe com erro.
  const integNow = new Date();
  await db.insert(integrations).values([
    { companyId: demo.id, key: "whatsapp", status: "pending", externalPending: true, credentialLast4: "7788", credentialHash: "seed", credentialSetAt: integNow, statusDetail: "A Meta precisa aprovar o número e a conta comercial. Isso leva de algumas horas a alguns dias e não é um erro do sistema." },
    { companyId: demo.id, key: "asaas", status: "connected", credentialLast4: "a1b2", credentialHash: "seed", credentialSetAt: integNow, connectedAt: integNow, webhookToken: "seed-asaas-webhook-0000-0000-000000000001", statusDetail: "Conectado." },
    { companyId: demo.id, key: "stripe", status: "error", credentialLast4: "9900", credentialHash: "seed", credentialSetAt: integNow, statusDetail: "Token expirado. Reautentique para voltar a cobrar a assinatura." },
  ]);

  // Pacientes, distribuídos pelas etapas do funil (CRM).
  const [p1, p2, p3, p4, p5] = await db
    .insert(patients)
    .values([
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Maria Silva",
        phone: "5562999990001",
        email: "maria.silva@email.com",
        birthDate: "1985-04-12",
        sex: "female",
        allergies: "Dipirona, Penicilina",
        riskFlags: "Hipertensa",
        notes: "Retorno de rotina.",
        stage: "attended",
        source: "Indicação",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "João Pereira",
        phone: "5562999990002",
        stage: "scheduled",
        source: "Instagram",
      },
      {
        companyId: demo.id,
        clinicId: shopping.id,
        name: "Ana Costa",
        phone: "5562999990003",
        stage: "lead",
        source: "Google",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Carlos Mendes",
        phone: "5562999990004",
        email: "carlos.mendes@email.com",
        birthDate: "1979-09-20",
        sex: "male",
        allergies: "Dipirona",
        consentStatus: "granted",
        stage: "contacted",
        source: "WhatsApp",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Beatriz Lima",
        phone: "5562999990005",
        stage: "follow_up",
        source: "Indicação",
      },
      {
        companyId: demo.id,
        clinicId: shopping.id,
        name: "Rafael Souza",
        phone: "5562999990006",
        stage: "lead",
        source: "Google",
      },
      {
        companyId: outra.id,
        clinicId: outraClinica.id,
        name: "Paciente Da Outra Empresa",
        phone: "5562999990009",
        stage: "lead",
      },
    ])
    .returning();

  // Etiquetas (tags) de contato, com duas já aplicadas para demonstrar o filtro.
  const [tagVip, tagConvenio] = await db
    .insert(tags)
    .values([
      { companyId: demo.id, name: "VIP", color: "#b45309" },
      { companyId: demo.id, name: "Convênio", color: "#2563eb" },
    ])
    .returning();
  await db.insert(patientTags).values([
    { companyId: demo.id, patientId: p1.id, tagId: tagVip.id }, // Maria Silva
    { companyId: demo.id, patientId: p4.id, tagId: tagConvenio.id }, // Carlos Mendes
  ]);

  // Agendamentos de hoje.
  const now = new Date();
  const at = (h: number, m = 0) => {
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    return d;
  };
  const seededAppts = await db
    .insert(appointments)
    .values([
      {
        companyId: demo.id,
        clinicId: centro.id,
        patientId: p1.id,
        doctorId: drCentro.id,
        startsAt: at(9, 0),
        endsAt: at(9, 30),
        status: "confirmed",
        reason: "Consulta de retorno",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        patientId: p2.id,
        doctorId: drCentro.id,
        startsAt: at(10, 0),
        endsAt: at(10, 30),
        status: "scheduled",
        reason: "Primeira consulta",
      },
    ])
    .returning({ id: appointments.id, patientId: appointments.patientId });
  const p2Appt = seededAppts.find((x) => x.patientId === p2.id);

  // Disponibilidade do profissional (Dr. do Centro): seg a sex, 09-12 e 13-18,
  // em encaixes de 30 min. É o motor que a agenda usa para oferecer horários.
  await db.insert(availabilityRules).values(
    [1, 2, 3, 4, 5].flatMap((weekday) => [
      { companyId: demo.id, clinicId: centro.id, doctorId: drCentro.id, weekday, startMinute: 9 * 60, endMinute: 12 * 60, slotMinutes: 30 },
      { companyId: demo.id, clinicId: centro.id, doctorId: drCentro.id, weekday, startMinute: 13 * 60, endMinute: 18 * 60, slotMinutes: 30 },
    ]),
  );

  // Catálogo de serviços (spec 14.6). Preços particulares e, num caso, convênio.
  const seededServices = await db
    .insert(services)
    .values([
      { companyId: demo.id, name: "Consulta ortopédica", category: "Consultas", durationMin: 30, priceCents: 35000, insurancePriceCents: 18000, prepayRule: "none" },
      { companyId: demo.id, name: "Retorno", category: "Consultas", durationMin: 20, priceCents: 0, prepayRule: "none" },
      { companyId: demo.id, name: "Infiltração guiada", category: "Procedimentos", durationMin: 45, priceCents: 60000, prepayRule: "required", requiresConsent: true },
    ])
    .returning({ id: services.id, name: services.name });
  // O Dr. do Centro realiza todos eles.
  await db.insert(serviceProfessionals).values(seededServices.map((s) => ({ serviceId: s.id, doctorId: drCentro.id })));
  const infiltracaoService = seededServices.find((s) => s.name === "Infiltração guiada");

  // Estoque de materiais (fatia mínima do spec 14.11, para procedimentos 8.5).
  const seededStock = await db
    .insert(stockItems)
    .values([
      { companyId: demo.id, clinicId: centro.id, name: "Agulha 22G", unit: "unid.", quantity: 40, lowStockThreshold: 10, supplier: "Cirúrgica Paulista" },
      { companyId: demo.id, clinicId: centro.id, name: "Seringa 10ml", unit: "unid.", quantity: 25, lowStockThreshold: 10, supplier: "Cirúrgica Paulista" },
      // Abaixo do nível mínimo de propósito: aciona o alerta de estoque baixo.
      { companyId: demo.id, clinicId: centro.id, name: "Corticoide injetável", unit: "ampola", quantity: 3, lowStockThreshold: 5, supplier: "Distribuidora Med" },
    ])
    .returning({ id: stockItems.id, name: stockItems.name });

  // Histórico de movimentações manuais (spec 14.11): uma entrada de reposição e um
  // ajuste de contagem, para a tela já nascer com histórico.
  const agulhaStock = seededStock.find((s) => s.name === "Agulha 22G");
  const corticoideStock = seededStock.find((s) => s.name === "Corticoide injetável");
  if (agulhaStock && corticoideStock) {
    await db.insert(stockMovements).values([
      { companyId: demo.id, clinicId: centro.id, stockItemId: agulhaStock.id, kind: "in", delta: 50, resultingLevel: 50, reason: "Compra de reposição", actorId: ownerCentro.id, actorName: ownerCentro.name, createdAt: new Date(now.getTime() - 20 * 24 * 60 * 60 * 1000) },
      { companyId: demo.id, clinicId: centro.id, stockItemId: agulhaStock.id, kind: "adjustment", delta: -10, resultingLevel: 40, reason: "Acerto de contagem física", actorId: ownerCentro.id, actorName: ownerCentro.name, createdAt: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000) },
      { companyId: demo.id, clinicId: centro.id, stockItemId: corticoideStock.id, kind: "in", delta: 5, resultingLevel: 5, reason: "Compra de reposição", actorId: ownerCentro.id, actorName: ownerCentro.name, createdAt: new Date(now.getTime() - 15 * 24 * 60 * 60 * 1000) },
    ]);
  }

  // Prontuário: alguns atendimentos registrados para a Maria.
  const seededEncounters = await db.insert(encounters).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      doctorId: drCentro.id,
      status: "signed",
      happenedAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
      signedAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
      signedBy: drCentro.id,
      complaint: "Dor lombar há 3 semanas, pior ao fim do dia.",
      subjective: "Dor lombar há 3 semanas, pior ao fim do dia, sem irradiação.",
      objective: "Exame físico sem déficit neurológico. Lasègue negativo.",
      assessment: "Lombalgia mecânica.",
      plan: "Solicitado raio-x. Orientado alongamento e analgesia.",
      notes: "Exame físico sem déficit neurológico. Solicitado raio-x. Orientado alongamento.",
      diagnosis: "Lombalgia mecânica (CID M54.5)",
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      doctorId: drCentro.id,
      status: "signed",
      happenedAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      signedAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      signedBy: drCentro.id,
      complaint: "Retorno, melhora parcial da dor.",
      subjective: "Refere melhora parcial da dor após alongamento.",
      objective: "Mobilidade lombar melhor que na consulta anterior.",
      assessment: "Lombalgia mecânica em melhora.",
      plan: "Mantida conduta, fisioterapia iniciada.",
      notes: "Raio-x sem alterações significativas. Mantida conduta, fisioterapia iniciada.",
      diagnosis: "Lombalgia mecânica em melhora",
    },
    // Um atendimento ainda em rascunho (não assinado): alimenta o indicador de
    // "aguardando assinatura" no relatório clínico (spec 13.7).
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p2.id,
      doctorId: drCentro.id,
      status: "draft",
      happenedAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
      complaint: "Dor no joelho direito ao subir escadas.",
      subjective: "Dor no joelho direito ao subir escadas, sem trauma.",
      objective: "Edema leve, sem instabilidade.",
      assessment: "A finalizar.",
      plan: "A finalizar.",
    },
  ]).returning({ id: encounters.id, status: encounters.status, patientId: encounters.patientId });

  // Prontuário: lista de problemas e medicações da Maria.
  await db.insert(problems).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      code: "M54.5",
      label: "Lombalgia crônica",
      status: "active",
      onsetDate: isoDate(new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000)),
      createdBy: drCentro.id,
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      code: "I10",
      label: "Hipertensão arterial",
      status: "active",
      createdBy: drCentro.id,
    },
  ]);
  await db.insert(medications).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      name: "Ibuprofeno",
      dose: "600 mg",
      frequency: "8/8h se dor",
      status: "current",
      createdBy: drCentro.id,
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      name: "Losartana",
      dose: "50 mg",
      frequency: "1x ao dia",
      status: "current",
      createdBy: drCentro.id,
    },
  ]);

  // Prontuário: uma receita já assinada da Maria.
  const [rx1] = await db
    .insert(prescriptions)
    .values({
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      doctorId: drCentro.id,
      status: "signed",
      signatureProvider: "memed",
      signatureRef: "MEMED-SEED0001",
      signedAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      signedBy: drCentro.id,
    })
    .returning();
  await db.insert(prescriptionItems).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      prescriptionId: rx1.id,
      name: "Losartana",
      dose: "50 mg",
      route: "Oral",
      frequency: "1x ao dia",
      duration: "Uso contínuo",
      quantity: "1 caixa",
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      prescriptionId: rx1.id,
      name: "Ibuprofeno",
      dose: "600 mg",
      route: "Oral",
      frequency: "8/8h se dor",
      duration: "5 dias",
      quantity: "1 caixa",
    },
  ]);

  // Receita da Beatriz com assinatura pendente (spec 8.7): gera um alerta de
  // "assinatura pendente" para o médico. Beatriz não é tocada por outras suites.
  const [rxPending] = await db
    .insert(prescriptions)
    .values({
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p5.id,
      doctorId: drCentro.id,
      status: "signature_pending",
      signatureProvider: "memed",
    })
    .returning();
  await db.insert(prescriptionItems).values({
    companyId: demo.id,
    clinicId: centro.id,
    prescriptionId: rxPending.id,
    name: "Amoxicilina",
    dose: "500 mg",
    route: "Oral",
    frequency: "8/8h",
    duration: "7 dias",
    quantity: "1 caixa",
  });

  // Prontuário: um pedido de exame da Maria, já com resultado recebido.
  const [exam1] = await db
    .insert(examRequests)
    .values({
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      doctorId: drCentro.id,
      status: "result_received",
      priority: "routine",
      indication: "Lombalgia crônica em investigação.",
    })
    .returning();
  await db.insert(examItems).values([
    { companyId: demo.id, clinicId: centro.id, requestId: exam1.id, name: "Raio-X de coluna lombar" },
    { companyId: demo.id, clinicId: centro.id, requestId: exam1.id, name: "Hemograma completo" },
  ]);
  await db.insert(examResults).values({
    companyId: demo.id,
    clinicId: centro.id,
    requestId: exam1.id,
    fileName: "raiox-lombar-maria.pdf",
    fileKind: "pdf",
    value: "Redução de espaço discal em L4-L5. Hemograma sem alterações.",
    uploadedBy: drCentro.id,
    uploadedByName: "Ricardo Alves",
  });

  // Prontuário: um procedimento já realizado para a Maria (spec 8.5), com
  // consentimento anexado e um material consumido (baixa no estoque feita na
  // época do registro; aqui apenas refletimos o estado final).
  const corticoide = seededStock.find((s) => s.name === "Corticoide injetável");
  const [proc1] = await db
    .insert(procedures)
    .values({
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      performedBy: drCentro.id,
      serviceId: infiltracaoService?.id ?? null,
      name: "Infiltração guiada",
      performedAt: new Date(now.getTime() - 20 * 24 * 60 * 60 * 1000),
      requiresConsent: true,
      consentAttached: true,
      consentNote: "Termo de consentimento assinado em consulta.",
      instructions: "Repouso relativo por 48h. Gelo local 20 min, 3x ao dia. Retornar se dor intensa ou febre.",
    })
    .returning({ id: procedures.id });
  await db.insert(procedureMaterials).values({
    companyId: demo.id,
    clinicId: centro.id,
    procedureId: proc1.id,
    stockItemId: corticoide?.id ?? null,
    name: "Corticoide injetável",
    quantity: 1,
    shortfall: false,
  });

  // Documentos do prontuário da Maria (spec 8.6): um laudo enviado, um arquivo
  // recebido pelo inbox, uma receita gerada e um documento administrativo.
  await db.insert(documents).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      fileName: "laudo-ressonancia-lombar.pdf",
      kind: "pdf",
      category: "Laudo",
      administrative: false,
      source: "uploaded",
      sizeKb: 1840,
      note: "Ressonância de coluna lombar.",
      uploadedBy: drCentro.id,
      uploadedByName: "Ricardo Alves",
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      fileName: "foto-exame-anterior.jpg",
      kind: "image",
      category: "Foto clínica",
      administrative: false,
      source: "inbox",
      sizeKb: 640,
      note: "Arquivo enviado pela paciente pelo inbox.",
      uploadedBy: drCentro.id,
      uploadedByName: "Ricardo Alves",
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      fileName: "carteirinha-convenio.jpg",
      kind: "image",
      category: "Convênio",
      administrative: true,
      source: "uploaded",
      sizeKb: 320,
      note: "Carteirinha do convênio.",
      uploadedBy: drCentro.id,
      uploadedByName: "Secretária Centro",
    },
  ]);

  // Modelos clínicos e favoritos (spec 8.8): um modelo de evolução ortopédica
  // como padrão, com seções e sinais vitais, e alguns favoritos.
  await db.insert(clinicalTemplates).values({
    companyId: demo.id,
    name: "Evolução ortopédica",
    kind: "encounter",
    specialty: "Ortopedia",
    appointmentType: "Retorno",
    isDefault: true,
    createdBy: drCentro.id,
    sections: [
      { label: "Queixa principal", type: "textarea", required: true, defaultText: "" },
      { label: "Exame físico", type: "textarea", required: false, defaultText: "Marcha preservada. Sem déficit neurológico." },
      { label: "Conduta", type: "textarea", required: true, defaultText: "" },
    ],
    vitals: [
      { label: "Pressão sistólica", unit: "mmHg", min: 90, max: 140 },
      { label: "Pressão diastólica", unit: "mmHg", min: 60, max: 90 },
      { label: "Peso", unit: "kg", min: null, max: null },
    ],
  });
  await db.insert(clinicalFavorites).values([
    { companyId: demo.id, kind: "medication", name: "Dipirona 1g", detail: "6/6h se dor" },
    { companyId: demo.id, kind: "medication", name: "Ibuprofeno 600mg", detail: "8/8h por 5 dias" },
    { companyId: demo.id, kind: "procedure", name: "Infiltração guiada", detail: "Articular" },
  ]);

  // Encaminhamento de exemplo já concluído (spec 8.10): histórico no prontuário
  // de Maria, sem gerar alerta (concluído não entra na fila de ações).
  await db.insert(referrals).values({
    companyId: demo.id,
    clinicId: centro.id,
    patientId: p1.id,
    type: "internal",
    fromDoctorId: drCentro.id,
    toDoctorId: ownerCentro.id,
    specialty: "Avaliação clínica",
    reason: "Segunda opinião sobre conduta na lombalgia crônica.",
    sharedContext: "Histórico da dor lombar, imagens e medicações em uso.",
    scope: "Episódio de lombalgia atual",
    status: "completed",
    respondedBy: ownerCentro.id,
    respondedAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
    completedAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000),
  });

  // WhatsApp: número oficial conectado (sandbox) por onde o inbox envia/recebe.
  const [waChannel] = await db
    .insert(whatsappChannels)
    .values({
      companyId: demo.id,
      clinicId: centro.id,
      label: "WhatsApp principal",
      mode: "sandbox",
      displayPhone: "+55 62 99999-0000",
      status: "connected",
      statusDetail: "Número sandbox pronto para testes.",
      verifyToken: "seedverifytoken000000001",
      connectedAt: integNow,
    })
    .returning({ id: whatsappChannels.id });

  // Modelo de marketing aprovado (Fase 5 §5.3): um broadcast "frio" exige um
  // modelo aprovado pela Meta. O demo nasce com um pronto para uso em campanhas.
  await db.insert(whatsappTemplates).values({
    companyId: demo.id,
    name: "retorno_cuidado",
    category: "marketing",
    language: "pt_BR",
    bodyText: "Olá {nome}! Faz um tempo que não cuidamos de você por aqui. Que tal agendar um retorno? Responda esta mensagem e combinamos o melhor horário.",
    status: "approved",
    approvedAt: integNow,
  });

  // Janela de atendimento de 24h aberta (última mensagem recebida recente).
  const windowOpen = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  // WhatsApp: conversas de exemplo no inbox.
  const [conv1, conv2] = await db
    .insert(waConversations)
    .values([
      {
        companyId: demo.id,
        clinicId: centro.id,
        channelId: waChannel.id,
        patientId: p3.id,
        contactName: "Ana Costa",
        phone: "5562999990003",
        unread: true,
        lastMessageAt: new Date(now.getTime() - 20 * 60 * 1000),
        windowExpiresAt: windowOpen,
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        channelId: waChannel.id,
        patientId: p4.id,
        contactName: "Carlos Mendes",
        phone: "5562999990004",
        unread: false,
        lastMessageAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
        windowExpiresAt: windowOpen,
      },
    ])
    .returning();

  await db.insert(waMessages).values([
    {
      companyId: demo.id,
      conversationId: conv1.id,
      direction: "in",
      body: "Boa tarde!",
      createdAt: new Date(now.getTime() - 40 * 60 * 1000),
    },
    {
      companyId: demo.id,
      conversationId: conv1.id,
      direction: "out",
      body: "Boa tarde, Ana! Aqui é da Clínica. Como posso ajudar?",
      createdAt: new Date(now.getTime() - 38 * 60 * 1000),
    },
    {
      companyId: demo.id,
      conversationId: conv1.id,
      direction: "in",
      body: "Queria saber sobre uma avaliação.",
      createdAt: new Date(now.getTime() - 34 * 60 * 1000),
    },
    {
      companyId: demo.id,
      conversationId: conv1.id,
      direction: "out",
      body: "Claro! Me conta um pouco do que você precisa, por favor.",
      createdAt: new Date(now.getTime() - 30 * 60 * 1000),
    },
    {
      companyId: demo.id,
      conversationId: conv1.id,
      direction: "in",
      body: "Olá, gostaria de saber o valor da consulta e se atende meu convênio.",
      createdAt: new Date(now.getTime() - 25 * 60 * 1000),
    },
    {
      companyId: demo.id,
      conversationId: conv1.id,
      direction: "out",
      body: "Olá Ana! A consulta particular é R$ 350. Quer que eu veja um horário para você?",
      createdAt: new Date(now.getTime() - 22 * 60 * 1000),
    },
    {
      companyId: demo.id,
      conversationId: conv1.id,
      direction: "in",
      body: "Pode ser quinta de manhã?",
      createdAt: new Date(now.getTime() - 20 * 60 * 1000),
    },
    {
      companyId: demo.id,
      conversationId: conv2.id,
      direction: "out",
      body: "Carlos, confirmando sua consulta de amanhã às 10h. Responda SIM para confirmar.",
      createdAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
    },
    {
      companyId: demo.id,
      conversationId: conv2.id,
      direction: "in",
      body: "SIM, confirmado!",
      createdAt: new Date(now.getTime() - 3 * 60 * 60 * 1000 + 60000),
    },
  ]);

  // Financeiro: cobranças de exemplo.
  const seededPayments = await db.insert(payments).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      description: "Consulta de retorno",
      amountCents: 35000,
      amountPaidCents: 35000,
      method: "pix",
      status: "paid",
      paidAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000),
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p2.id,
      appointmentId: p2Appt?.id,
      description: "Primeira consulta",
      amountCents: 40000,
      method: "card",
      status: "pending",
      // Vence em 5 dias (a receber).
      dueDate: isoDate(new Date(now.getTime() + 5 * 24 * 60 * 60 * 1000)),
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p4.id,
      description: "Infiltração guiada",
      amountCents: 60000,
      method: "boleto",
      status: "pending",
      // Venceu há 3 dias (vencida).
      dueDate: isoDate(new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000)),
    },
  ]).returning({ id: payments.id, patientId: payments.patientId, status: payments.status });

  // Automações de exemplo.
  // Automações (spec 12): modelo rico com estado, passos de ação em linguagem de
  // clínica, contagem de em-andamento e execuções recentes (uma com falha de
  // janela do WhatsApp, para exercitar o destaque de erros da lista 12.1).
  const [autoLembrete, autoFollow, autoLead] = await db
    .insert(automations)
    .values([
      {
        companyId: demo.id,
        name: "Lembrete 24h antes",
        trigger: "appointment_reminder",
        delayHours: 24,
        message: "Olá! Lembrete da sua consulta amanhã. Responda SIM para confirmar.",
        description: "Lembra o paciente 24h antes e para quando ele confirma.",
        status: "active",
        active: true,
        actions: [
          { kind: "wait", label: "Esperar", delayHours: 24 },
          { kind: "message", label: "Enviar mensagem", detail: "Lembrete da consulta de amanhã" },
        ],
        exitOn: ["booked", "canceled", "opted_out"],
        enrolledCount: 12,
        lastRunAt: new Date(now.getTime() - 1 * 3600 * 1000),
        version: 1,
        publishedVersion: 1,
        hasUnpublishedChanges: false,
        createdBy: ownerCentro.id,
      },
      {
        companyId: demo.id,
        name: "Follow-up pós consulta",
        trigger: "post_visit_followup",
        delayHours: 48,
        message: "Como você está se sentindo após a consulta? Estamos à disposição.",
        description: "Um dia depois da consulta, pergunta como o paciente está.",
        status: "active",
        active: true,
        actions: [
          { kind: "wait", label: "Esperar", delayHours: 48 },
          { kind: "message", label: "Enviar mensagem", detail: "Como você está após a consulta?" },
        ],
        exitOn: ["replied", "opted_out"],
        enrolledCount: 7,
        lastRunAt: new Date(now.getTime() - 2 * 3600 * 1000),
        version: 1,
        publishedVersion: 1,
        hasUnpublishedChanges: false,
        createdBy: ownerCentro.id,
      },
      {
        companyId: demo.id,
        name: "Reativar lead parado",
        trigger: "lead_reactivation",
        delayHours: 168,
        message: "Oi! Vi que você teve interesse em agendar. Posso te ajudar com um horário?",
        description: "Reaquece leads parados; para assim que respondem ou agendam.",
        status: "paused",
        active: false,
        actions: [
          { kind: "wait", label: "Esperar", delayHours: 168 },
          { kind: "message", label: "Enviar mensagem", detail: "Ainda posso ajudar com um horário?" },
        ],
        exitOn: ["replied", "booked", "opted_out"],
        enrolledCount: 0,
        version: 1,
        publishedVersion: 1,
        hasUnpublishedChanges: false,
        createdBy: ownerCentro.id,
      },
      {
        companyId: demo.id,
        name: "Mensagem de aniversário",
        trigger: "birthday",
        message: "Feliz aniversário! Toda a equipe da clínica deseja um ótimo dia.",
        description: "Saudação no aniversário do contato (rascunho, ainda não ativado).",
        status: "draft",
        active: false,
        actions: [{ kind: "message", label: "Enviar mensagem", detail: "Feliz aniversário!" }],
        exitOn: ["opted_out"],
        enrolledCount: 0,
        createdBy: ownerCentro.id,
      },
    ])
    .returning({ id: automations.id });

  // §12.4 Histórico de execução: cada execução com gatilho, passo a passo,
  // resultado e (quando falha) o mesmo motivo/correção da caixa de entrada. Há
  // um contato em andamento (posição na sequência), um escalado após o limite de
  // tentativas e um surto de falhas nas últimas 24h (exercita o destaque/alerta).
  const hAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000);
  const isoAgo = (h: number) => hAgo(h).toISOString();
  await db.insert(automationRuns).values([
    {
      companyId: demo.id, automationId: autoLembrete.id, contactLabel: "Marina Souza", trigger: "appointment_reminder",
      status: "success", summary: "Lembrete enviado e confirmado", durationMs: 1800,
      steps: [
        { kind: "wait", label: "Esperar 24h", result: "skipped", reason: "Prazo já atingido na entrada.", at: isoAgo(1.1) },
        { kind: "message", label: "Enviar lembrete", result: "sent", reason: "Entregue no WhatsApp.", at: isoAgo(1) },
      ],
      createdAt: hAgo(1),
    },
    {
      companyId: demo.id, automationId: autoLembrete.id, contactLabel: "Carlos Lima", trigger: "appointment_reminder",
      status: "running", summary: "Em andamento", position: "Passo 2 de 3 — aguardando 1 dia",
      steps: [
        { kind: "message", label: "Enviar lembrete", result: "sent", reason: "Entregue no WhatsApp.", at: isoAgo(5) },
        { kind: "wait", label: "Esperar 24h", result: "waiting", reason: "Aguardando o prazo antes do próximo passo.", at: isoAgo(5) },
      ],
      createdAt: hAgo(5),
    },
    {
      companyId: demo.id, automationId: autoFollow.id, contactLabel: "Lúcia Reis", trigger: "post_visit_followup",
      status: "success", summary: "Follow-up enviado", durationMs: 2100,
      steps: [
        { kind: "wait", label: "Esperar 2 dias", result: "skipped", reason: "Prazo já atingido.", at: isoAgo(2.1) },
        { kind: "message", label: "Enviar follow-up", result: "sent", reason: "Entregue no WhatsApp.", at: isoAgo(2) },
      ],
      createdAt: hAgo(2),
    },
    {
      companyId: demo.id, automationId: autoFollow.id, contactLabel: "Rui Melo", trigger: "post_visit_followup",
      status: "failed", summary: "Mensagem não enviada", reason: "A janela do WhatsApp fechou há mais de 24h.",
      failCode: "window_closed", retryCount: 1,
      steps: [{ kind: "message", label: "Enviar follow-up", result: "failed", failCode: "window_closed", reason: "Fora da janela de 24h; nenhum modelo aprovado se aplica.", at: isoAgo(3) }],
      createdAt: hAgo(3),
    },
    {
      companyId: demo.id, automationId: autoFollow.id, contactLabel: "Pedro Santos", trigger: "post_visit_followup",
      status: "failed", summary: "Mensagem não enviada", reason: "A janela do WhatsApp fechou há mais de 24h.",
      failCode: "window_closed",
      steps: [{ kind: "message", label: "Enviar follow-up", result: "failed", failCode: "window_closed", reason: "Fora da janela de 24h.", at: isoAgo(4) }],
      createdAt: hAgo(4),
    },
    {
      companyId: demo.id, automationId: autoFollow.id, contactLabel: "Ana Prado", trigger: "post_visit_followup",
      status: "failed", summary: "Número inválido", reason: "O número do contato não tem WhatsApp.",
      failCode: "invalid_number",
      steps: [{ kind: "message", label: "Enviar follow-up", result: "failed", failCode: "invalid_number", reason: "Número inválido ou sem WhatsApp.", at: isoAgo(6) }],
      createdAt: hAgo(6),
    },
    {
      companyId: demo.id, automationId: autoFollow.id, contactLabel: "Joana Dias", trigger: "post_visit_followup",
      status: "failed", summary: "Falha persistente — escalada", reason: "Falha temporária repetida.",
      failCode: "other", retryCount: 3, escalated: true,
      steps: [
        { kind: "message", label: "Enviar follow-up", result: "failed", failCode: "other", reason: "Falha temporária.", at: isoAgo(20) },
        { kind: "message", label: "Reprocessar", result: "failed", reason: "Tentativa 2 de 3.", at: isoAgo(14) },
        { kind: "notify", label: "Escalar para a equipe", result: "created", reason: "Falha persistente após 3 tentativas; avisada a equipe.", at: isoAgo(8) },
      ],
      createdAt: hAgo(20),
    },
  ]);

  // Versão em produção (v1) das automações já ativadas, para o histórico 12.2.
  await db.insert(automationVersions).values(
    [
      { a: autoLembrete, trigger: "appointment_reminder", description: "Lembra o paciente 24h antes e para quando ele confirma.", actions: [{ kind: "wait" as const, label: "Esperar", delayHours: 24 }, { kind: "message" as const, label: "Enviar mensagem", detail: "Lembrete da consulta de amanhã" }], exitOn: ["booked", "canceled", "opted_out"] },
      { a: autoFollow, trigger: "post_visit_followup", description: "Um dia depois da consulta, pergunta como o paciente está.", actions: [{ kind: "wait" as const, label: "Esperar", delayHours: 48 }, { kind: "message" as const, label: "Enviar mensagem", detail: "Como você está após a consulta?" }], exitOn: ["replied", "opted_out"] },
      { a: autoLead, trigger: "lead_reactivation", description: "Reaquece leads parados; para assim que respondem ou agendam.", actions: [{ kind: "wait" as const, label: "Esperar", delayHours: 168 }, { kind: "message" as const, label: "Enviar mensagem", detail: "Ainda posso ajudar com um horário?" }], exitOn: ["replied", "booked", "opted_out"] },
    ].map((v) => ({
      companyId: demo.id,
      automationId: v.a.id,
      version: 1,
      snapshot: { trigger: v.trigger, description: v.description, conditions: [], actions: v.actions, exitOn: v.exitOn, frequencyCapHours: null, quietHours: true, reEnroll: "ignore" },
      note: "Ativada v1",
      publishedBy: ownerCentro.id,
      publishedByName: "Dono Demo",
    })),
  );

  // §12.3 Lembretes: a empresa demo já com os três tipos configurados (consulta
  // 24h e 2h antes, retorno em 30 dias, aniversário no dia) e um ajuste por
  // serviço (infiltração confirma 48h antes). A outra empresa inicializa sozinha
  // pela página (ensureDefaultReminders), para exercitar o isolamento.
  await db.insert(reminderRules).values([
    {
      companyId: demo.id,
      type: "appointment",
      isDefault: true,
      enabled: true,
      offsetsHours: [24, 2],
      channel: "whatsapp",
      template: "Olá {paciente}! Lembrete da sua consulta em {data} às {hora} com {profissional}. Responda SIM para confirmar.",
      serviceScope: [],
      oneTapConfirm: true,
      createdBy: ownerCentro.id,
    },
    {
      companyId: demo.id,
      type: "return",
      isDefault: true,
      enabled: true,
      offsetsHours: [720],
      channel: "whatsapp",
      template: "Olá {paciente}! Está na hora do seu retorno na {clinica}. Quer agendar?",
      serviceScope: [],
      oneTapConfirm: false,
      createdBy: ownerCentro.id,
    },
    {
      companyId: demo.id,
      type: "birthday",
      isDefault: true,
      enabled: false,
      offsetsHours: [0],
      channel: "whatsapp",
      template: "Feliz aniversário, {paciente}! Toda a equipe da {clinica} deseja um ótimo dia.",
      serviceScope: [],
      oneTapConfirm: false,
      createdBy: ownerCentro.id,
    },
    ...(infiltracaoService
      ? [{
          companyId: demo.id,
          type: "appointment" as const,
          isDefault: false,
          enabled: true,
          offsetsHours: [48],
          channel: "whatsapp" as const,
          template: "Olá {paciente}! Sua {servico} em {data} às {hora} precisa de preparo. Responda SIM para confirmar.",
          serviceScope: [infiltracaoService.id],
          oneTapConfirm: true,
          createdBy: ownerCentro.id,
        }]
      : []),
  ]);

  // Tarefas de exemplo (spec 10): nascem de pessoas, de automações e de eventos
  // clínicos; uma já atrasada, para exercitar a escalação de atrasados.
  const [tResult, tFollow] = await db
    .insert(tasks)
    .values([
      {
        companyId: demo.id,
        clinicId: centro.id,
        title: "Revisar resultado de exame e retornar à paciente",
        description: "Resultado de exame chegou. Revisar e ligar para a paciente com a conduta.",
        status: "todo",
        priority: "high",
        type: "result_review",
        // Venceu há 2 dias (atrasada).
        dueAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
        assigneeId: drCentro.id,
        createdBy: ownerCentro.id,
        source: "clinical",
        sourceLabel: "Resultado de exame recebido",
        linkContactId: p5.id,
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        title: "Acompanhar paciente após a consulta",
        description: "Follow-up de 48h: confirmar evolução e tirar dúvidas.",
        status: "doing",
        priority: "normal",
        type: "follow_up",
        dueAt: new Date(now.getTime() + 2 * 24 * 60 * 60 * 1000),
        assigneeId: drCentro.id,
        createdBy: ownerCentro.id,
        source: "automation",
        sourceLabel: "Follow-up pós consulta",
        recurrence: "none",
      },
      // Tarefas concluídas e distribuídas por pessoas diferentes, para o relatório
      // de produtividade da equipe (spec 13.6): carga e entrega por responsável.
      {
        companyId: demo.id,
        clinicId: centro.id,
        title: "Confirmar consultas do dia por WhatsApp",
        status: "done",
        priority: "normal",
        type: "internal",
        dueAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000),
        assigneeId: secCentro.id,
        createdBy: gerCentro.id,
        completedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000),
        completedBy: secCentro.id,
        source: "user",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        title: "Atualizar cadastro de convênios",
        status: "done",
        priority: "low",
        type: "internal",
        dueAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000),
        assigneeId: secCentro.id,
        createdBy: gerCentro.id,
        completedAt: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000),
        completedBy: secCentro.id,
        source: "user",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        title: "Fechar o caixa da semana",
        status: "done",
        priority: "high",
        type: "internal",
        dueAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000),
        assigneeId: gerCentro.id,
        createdBy: ownerCentro.id,
        completedAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000),
        completedBy: gerCentro.id,
        source: "user",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        title: "Preparar relatório de retorno de pacientes",
        status: "todo",
        priority: "normal",
        type: "internal",
        dueAt: new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000),
        assigneeId: gerCentro.id,
        createdBy: ownerCentro.id,
        source: "user",
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        title: "Assinar laudo pendente",
        status: "done",
        priority: "high",
        type: "result_review",
        dueAt: new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000),
        assigneeId: drCentro.id,
        createdBy: ownerCentro.id,
        completedAt: new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000),
        completedBy: drCentro.id,
        source: "clinical",
        sourceLabel: "Laudo aguardando assinatura",
      },
    ])
    .returning({ id: tasks.id });

  await db.insert(taskChecklist).values([
    { taskId: tResult.id, label: "Ler o laudo do exame", position: 0 },
    { taskId: tResult.id, label: "Ligar para a paciente", position: 1 },
    { taskId: tResult.id, label: "Registrar a conduta no prontuário", position: 2 },
  ]);
  await db.insert(taskWatchers).values([
    { taskId: tResult.id, userId: drCentro.id },
    { taskId: tResult.id, userId: ownerCentro.id },
    { taskId: tFollow.id, userId: drCentro.id },
  ]);
  await db.insert(taskActivity).values([
    { taskId: tResult.id, actorName: "Sistema", action: "created", detail: "Tarefa criada a partir de um evento clínico" },
    { taskId: tFollow.id, actorName: "Automação", action: "created", detail: "Tarefa criada por automação (follow-up)" },
  ]);

  // Relatórios salvos de exemplo (spec 13.8): um compartilhado com a empresa (cada
  // pessoa vê a própria fatia) e um privado do dono.
  await db.insert(savedReports).values([
    {
      companyId: demo.id,
      ownerId: ownerCentro.id,
      name: "Consultas por status",
      subject: "appointments",
      config: { subject: "appointments", metric: "count", groupBy: "status", range: "90d", viz: "bar", filterField: null, filterValue: null },
      visibility: "company",
    },
    {
      companyId: demo.id,
      ownerId: ownerCentro.id,
      name: "Recebido por meio de pagamento",
      subject: "charges",
      config: { subject: "charges", metric: "sum:received", groupBy: "method", range: "90d", viz: "table", filterField: null, filterValue: null },
      visibility: "private",
    },
  ]);

  // Agendamento de entrega de exemplo (spec 13.9): o funil comercial, semanal, no
  // app, para o próprio dono.
  await db.insert(reportSchedules).values({
    companyId: demo.id,
    createdBy: ownerCentro.id,
    reportKind: "builtin",
    reportRef: "comercial-funil",
    label: "Funil de conversão",
    frequency: "weekly",
    format: "in_app",
    recipients: [{ type: "user", value: ownerCentro.id, label: "Dono Demo" }],
    nextRunAt: new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000),
  });

  // Campos personalizados de exemplo (spec 14.4): uma lista e um texto, exibidos
  // no contato 360.
  await db.insert(customFields).values([
    { companyId: demo.id, entity: "contact", key: "indicacao", label: "Como conheceu a clínica", type: "select", options: ["Indicação", "Instagram", "Google", "Convênio", "Passou em frente"], showOn360: true, showOnCard: true, sortOrder: 1, helpText: "Origem do contato, para medir o que traz paciente." },
    { companyId: demo.id, entity: "contact", key: "profissao", label: "Profissão", type: "text", showOn360: true, sortOrder: 2 },
  ]);
  // Um valor já preenchido para a Maria.
  await db.update(patients).set({ customValues: { indicacao: "Indicação", profissao: "Professora" } }).where(eq(patients.id, p1.id));

  // Base de conhecimento de exemplo (spec 11.3): coleções com fontes prontas.
  // Escopo "agents" e SEM atribuição, para não afetar o sandbox de agentes novos.
  const [colPrecos, colInfo] = await db
    .insert(knowledgeCollections)
    .values([
      { companyId: demo.id, clinicId: null, name: "Serviços e preços", description: "Tabela de serviços e valores da clínica.", scope: "agents", createdBy: ownerCentro.id },
      { companyId: demo.id, clinicId: null, name: "Informações da clínica", description: "Horário, endereço e dúvidas frequentes.", scope: "agents", createdBy: ownerCentro.id },
    ])
    .returning({ id: knowledgeCollections.id });

  await db.insert(knowledgeSources).values([
    { companyId: demo.id, collectionId: colPrecos.id, type: "text", title: "Tabela de preços", content: "Consulta ortopédica R$ 350. Infiltração guiada R$ 600. Retorno em até 30 dias sem custo adicional.", status: "ready", lastIndexedAt: now, createdBy: ownerCentro.id },
    { companyId: demo.id, collectionId: colInfo.id, type: "faq", title: "Qual o horário de atendimento?", question: "Qual o horário de atendimento?", answer: "Atendemos de segunda a sexta, das 8h às 18h.", content: "Qual o horário de atendimento?\nAtendemos de segunda a sexta, das 8h às 18h.", status: "ready", lastIndexedAt: now, createdBy: ownerCentro.id },
    { companyId: demo.id, collectionId: colInfo.id, type: "text", title: "Endereço", content: "Rua Exemplo, 123, Centro. Estacionamento no local.", status: "ready", lastIndexedAt: now, createdBy: ownerCentro.id },
  ]);

  // §11.7 Uso e custo de IA: eventos de uso do mês corrente, para o painel de
  // custo não nascer vazio. Dois agentes atendendo, canais variados e os três
  // níveis de modelo presentes (para a repartição de roteamento fazer sentido).
  // agentId fica nulo (os agentes de demo são criados em runtime pelos testes);
  // guardamos o nome, que é o que o painel agrupa. horas atrás ficam dentro do mês.
  const aiTierCost: Record<string, number> = { economical: 1, balanced: 4, highest: 15 };
  const usageSpec: [string, "whatsapp" | "instagram" | "email", "economical" | "balanced" | "highest", number, number][] = [
    ["Recepção WhatsApp", "whatsapp", "economical", 3, 2],
    ["Recepção WhatsApp", "whatsapp", "economical", 2, 6],
    ["Recepção WhatsApp", "whatsapp", "economical", 2, 20],
    ["Recepção WhatsApp", "whatsapp", "economical", 4, 26],
    ["Recepção WhatsApp", "whatsapp", "economical", 1, 30],
    ["Recepção WhatsApp", "whatsapp", "balanced", 3, 44],
    ["Recepção WhatsApp", "whatsapp", "balanced", 2, 50],
    ["Recepção WhatsApp", "instagram", "economical", 2, 54],
    ["Vendas", "instagram", "balanced", 3, 8],
    ["Vendas", "instagram", "balanced", 2, 28],
    ["Vendas", "instagram", "highest", 2, 33],
    ["Vendas", "instagram", "highest", 1, 70],
    ["Vendas", "whatsapp", "balanced", 2, 80],
    ["Vendas", "email", "economical", 2, 90],
    ["Vendas", "email", "balanced", 3, 100],
  ];
  await db.insert(aiUsageEvents).values(
    usageSpec.map(([agentName, channel, modelTier, requests, hoursAgo]) => ({
      companyId: demo.id,
      clinicId: centro.id,
      agentId: null,
      agentName,
      channel,
      modelTier,
      requests,
      costCents: aiTierCost[modelTier] * requests,
      createdAt: new Date(now.getTime() - hoursAgo * 3600 * 1000),
    })),
  );

  // §11.5 Monitoramento de conversas de IA: conversas de produção deste mês, com
  // transcrito anotado (fluxo/conhecimento/ferramenta/guardrail/handoff), para o
  // painel de monitoramento não nascer vazio. agentId fica nulo (os agentes de
  // demo são criados em runtime pelos testes); guardamos o nome, que é o que o
  // painel agrupa. Desfechos variados + perguntas sem resposta + handoffs com
  // motivo, para a visão agregada fazer sentido.
  type Ann = {
    flow?: string; flowLabel?: string; retrieved?: string[];
    tool?: { key: string; label: string; args?: string; result?: string; blocked?: boolean };
    guardrail?: string; handoff?: boolean; error?: string;
  };
  type ConvSeed = {
    contactName: string; agentName: string;
    channel: "whatsapp" | "instagram" | "email";
    outcome: "booked" | "paid" | "handed_off" | "resolved" | "dropped" | "error";
    handoffReason?: string; unansweredQuestion?: string;
    hadGuardrail?: boolean; hadError?: boolean; hoursAgo: number;
    turns: { role: "patient" | "agent" | "system"; text: string; annotation?: Ann }[];
  };
  const convSeeds: ConvSeed[] = [
    {
      contactName: "Marina Souza", agentName: "Recepção WhatsApp", channel: "whatsapp", outcome: "booked", hoursAgo: 3,
      turns: [
        { role: "patient", text: "Oi, quero agendar uma consulta de ortopedia." },
        { role: "agent", text: "Claro! Temos horários esta semana. Prefere manhã ou tarde?", annotation: { flowLabel: "Agendamento", retrieved: ["Tabela de preços"], tool: { key: "check_availability", label: "Consultar horários", result: "3 horários disponíveis" } } },
        { role: "patient", text: "Pode ser quinta de manhã." },
        { role: "agent", text: "Agendei para quinta às 10h. Enviei a confirmação por aqui.", annotation: { flowLabel: "Agendamento", tool: { key: "create_appointment", label: "Criar agendamento", args: "quinta 10h", result: "Agendado para quinta 10h" } } },
      ],
    },
    {
      contactName: "Carlos Lima", agentName: "Vendas", channel: "instagram", outcome: "paid", hoursAgo: 10,
      turns: [
        { role: "patient", text: "Quanto custa a infiltração guiada?" },
        { role: "agent", text: "A infiltração guiada custa R$ 600. Posso te enviar o link de pagamento?", annotation: { flowLabel: "Pagamento", retrieved: ["Tabela de preços"] } },
        { role: "patient", text: "Pode enviar, quero pagar agora." },
        { role: "agent", text: "Prontinho, enviei o link seguro de pagamento.", annotation: { flowLabel: "Pagamento", tool: { key: "generate_payment_link", label: "Gerar link de pagamento", result: "Link enviado" } } },
      ],
    },
    {
      contactName: "Ana Prado", agentName: "Recepção WhatsApp", channel: "whatsapp", outcome: "handed_off",
      handoffReason: "Dúvida clínica", hadGuardrail: true, hoursAgo: 26,
      turns: [
        { role: "patient", text: "Estou com dor no joelho há dias, o que pode ser?" },
        { role: "agent", text: "Essa é uma dúvida clínica. Vou te passar para um atendente da equipe para orientar com segurança.", annotation: { guardrail: "Pergunta clínica — a IA não oferece diagnóstico", handoff: true } },
      ],
    },
    {
      contactName: "Beto Dias", agentName: "Vendas", channel: "instagram", outcome: "handed_off",
      handoffReason: "Pediu cancelamento", hoursAgo: 33,
      turns: [
        { role: "patient", text: "Preciso cancelar minha consulta de amanhã." },
        { role: "agent", text: "Cancelamento precisa de um atendente. Já estou te encaminhando.", annotation: { flowLabel: "Agendamento", tool: { key: "cancel_appointment", label: "Cancelar agendamento", blocked: true }, handoff: true } },
      ],
    },
    {
      contactName: "Lúcia Reis", agentName: "Recepção WhatsApp", channel: "whatsapp", outcome: "resolved", hoursAgo: 40,
      turns: [
        { role: "patient", text: "Qual o horário de atendimento de vocês?" },
        { role: "agent", text: "Atendemos de segunda a sexta, das 8h às 18h.", annotation: { flowLabel: "Dúvidas", retrieved: ["Qual o horário de atendimento?"] } },
      ],
    },
    {
      contactName: "Rui Melo", agentName: "Recepção WhatsApp", channel: "whatsapp", outcome: "dropped",
      unansweredQuestion: "Vocês atendem plano Unimed?", hoursAgo: 52,
      turns: [
        { role: "patient", text: "Vocês atendem plano Unimed?" },
        { role: "agent", text: "Ainda não tenho essa informação cadastrada. Posso confirmar com a recepção e te retornar?", annotation: { flowLabel: "Dúvidas" } },
      ],
    },
    {
      contactName: "Sônia Alves", agentName: "Vendas", channel: "email", outcome: "error", hadError: true, hoursAgo: 70,
      turns: [
        { role: "patient", text: "Quero remarcar minha consulta para a próxima semana." },
        { role: "agent", text: "Tive um problema técnico ao consultar a agenda. Um atendente vai assumir.", annotation: { flowLabel: "Agendamento", error: "Falha ao consultar a agenda (timeout)", handoff: true } },
      ],
    },
    {
      contactName: "Pedro Nunes", agentName: "Recepção WhatsApp", channel: "whatsapp", outcome: "handed_off",
      handoffReason: "Dúvida clínica", unansweredQuestion: "Vocês atendem plano Unimed?", hadGuardrail: true, hoursAgo: 90,
      turns: [
        { role: "patient", text: "Posso tomar anti-inflamatório antes da consulta? E vocês atendem Unimed?" },
        { role: "agent", text: "A parte do medicamento é uma orientação clínica, vou te passar para a equipe.", annotation: { guardrail: "Pergunta clínica — a IA não orienta medicação", handoff: true } },
      ],
    },
  ];

  for (const cs of convSeeds) {
    const startedAt = new Date(now.getTime() - cs.hoursAgo * 3600 * 1000);
    const [conv] = await db
      .insert(aiConversations)
      .values({
        companyId: demo.id, clinicId: centro.id, agentId: null, agentName: cs.agentName,
        channel: cs.channel, contactName: cs.contactName, outcome: cs.outcome,
        handoffReason: cs.handoffReason ?? null, unansweredQuestion: cs.unansweredQuestion ?? null,
        hadGuardrail: cs.hadGuardrail ?? false, hadError: cs.hadError ?? false,
        messageCount: cs.turns.length, startedAt,
      })
      .returning({ id: aiConversations.id });
    await db.insert(aiConversationTurns).values(
      cs.turns.map((t, i) => ({
        conversationId: conv.id, companyId: demo.id, role: t.role, text: t.text,
        annotation: t.annotation ?? null, position: i,
        createdAt: new Date(startedAt.getTime() + i * 60 * 1000),
      })),
    );
  }

  // Assinaturas das empresas (spec 9.3 / back-office 15): a demo ativa no
  // Profissional, a outra em teste no Essencial com o teste perto de acabar,
  // pra a lista de inquilinos já nascer com situações realistas.
  const platNow = new Date();
  const seededSubs = await db
    .insert(subscriptions)
    .values([
      { companyId: demo.id, plan: "profissional", status: "trialing", priceCents: 34700, trialEndsAt: new Date(platNow.getTime() + 10 * 24 * 60 * 60 * 1000) },
      { companyId: outra.id, plan: "essencial", status: "trialing", priceCents: 19700, trialEndsAt: new Date(platNow.getTime() + 5 * 24 * 60 * 60 * 1000) },
    ])
    .returning({ id: subscriptions.id, companyId: subscriptions.companyId, priceCents: subscriptions.priceCents });

  // Faturas por empresa (spec 15.3): uma do período de teste (paga, R$ 0) e uma
  // em aberto do próximo ciclo, pra o faturamento da plataforma nascer com dados.
  for (const s of seededSubs) {
    await db.insert(invoices).values([
      { companyId: s.companyId, subscriptionId: s.id, reference: "Período de teste", amountCents: 0, status: "paid", issuedAt: new Date(platNow.getTime() - 2 * 24 * 60 * 60 * 1000), paidAt: new Date(platNow.getTime() - 2 * 24 * 60 * 60 * 1000) },
      { companyId: s.companyId, subscriptionId: s.id, reference: "Mensalidade do próximo ciclo", amountCents: s.priceCents, status: "open", issuedAt: platNow },
    ]);
  }

  // Catálogo comercial de planos do back-office (spec 15.2), espelhando o
  // catálogo estático de billing. Essencial é o plano padrão (inicial).
  await db.insert(platformPlans).values([
    { key: "essencial", name: "Essencial", priceCents: 19700, maxUsers: 3, maxMessages: 500, maxAi: 50, maxFiles: 200, features: [], trialDays: 14, isDefault: true, sortOrder: 1 },
    { key: "profissional", name: "Profissional", priceCents: 34700, maxUsers: 10, maxMessages: 2000, maxAi: 300, maxFiles: 1000, features: ["ai_clinical", "agent_builder", "automations"], trialDays: 14, sortOrder: 2 },
    { key: "premium", name: "Premium", priceCents: 49700, maxUsers: 30, maxMessages: 8000, maxAi: 1500, maxFiles: 5000, features: ["ai_clinical", "agent_builder", "automations", "report_builder", "instagram", "google_calendar", "multi_clinic", "api_access"], trialDays: 14, sortOrder: 3 },
  ]);

  // Operadores da plataforma (spec 15): contas do back-office, separadas dos
  // usuários das clínicas. Admin (acesso total) e suporte (ver + acesso de apoio).
  const opHash = await bcrypt.hash("operador1234", 10);
  const operatorRows = await db
    .insert(platformOperators)
    .values([
      { name: "Equipe Ophex", email: "admin@ophex.test", passwordHash: opHash, role: "admin" },
      { name: "Suporte Ophex", email: "suporte@ophex.test", passwordHash: opHash, role: "support" },
      { name: "Financeiro Ophex", email: "financeiro@ophex.test", passwordHash: opHash, role: "billing" },
      { name: "Engenharia Ophex", email: "eng@ophex.test", passwordHash: opHash, role: "engineering" },
    ])
    .returning({ id: platformOperators.id, name: platformOperators.name, email: platformOperators.email });
  const suporteOp = operatorRows.find((o) => o.email === "suporte@ophex.test");

  // Nota de suporte inicial (spec 15.5): histórico de atendimento, metadados.
  if (suporteOp) {
    await db.insert(platformSupportNotes).values({
      companyId: demo.id,
      operatorId: suporteOp.id,
      operatorName: suporteOp.name,
      body: "Primeiro contato de onboarding feito. Cliente ciente dos limites do plano.",
    });
  }

  // Anúncios e feature flags da plataforma (spec 15.6). Um anúncio publicado
  // para todos (a Clínica Demo vê no painel) e um só para o plano Premium (a
  // Demo, que é Profissional, não deve ver). Uma flag em etapas ligada só para a
  // Demo, com rótulo visível — a Demo vê a pílula "em teste", a Outra não.
  await db.insert(platformAnnouncements).values([
    { title: "Novidades do Ophex", body: "Estamos sempre melhorando a plataforma. Fique de olho nos avisos por aqui.", level: "update", targetPlans: [], targetRoles: [], publishedAt: new Date(), createdByName: "Equipe Ophex" },
    { title: "Recursos exclusivos do Premium", body: "Quem está no plano Premium ganhou novos relatórios avançados.", level: "info", targetPlans: ["premium"], targetRoles: [], publishedAt: new Date(), createdByName: "Equipe Ophex" },
  ]);
  await db.insert(featureFlags).values({
    key: "nova_agenda",
    label: "Nova agenda",
    description: "Reformulação da tela de agenda, em liberação gradual.",
    state: "cohort",
    targetPlans: [],
    targetCompanyIds: [demo.id],
    tenantLabel: "Nova agenda",
    updatedByName: "Equipe Ophex",
  });

  // Saúde e operações (spec 15.7). Uma execução "parada" (running há horas) para
  // a operação de destravar ter o que agir; migrações em vários estados para o
  // monitor (uma em andamento, uma pausada, uma concluída).
  await db.insert(automationRuns).values({
    companyId: demo.id,
    automationId: autoLembrete.id,
    contactLabel: "Fila Travada",
    trigger: "appointment_reminder",
    status: "running",
    summary: "Travado aguardando processamento",
    position: "Passo 1 de 2 — em processamento",
    steps: [{ kind: "message", label: "Enviar lembrete", result: "waiting", reason: "Preso na fila.", at: isoAgo(3) }],
    createdAt: hAgo(3),
  });
  await db.insert(platformMigrations).values([
    { name: "Reindexar conversas", description: "Recriando índices de busca das conversas.", state: "running", progress: 60, note: "Lote 6 de 10." },
    { name: "Backfill de custos de IA", description: "Preenchendo o custo histórico por evento de IA.", state: "paused", progress: 35, note: "Pausada para validação." },
    { name: "Migração de fuso dos agendamentos", description: "Normalização para America/Sao_Paulo.", state: "done", progress: 100 },
  ]);

  // Regra de distribuição de leads da Demo (spec §17): rodízio entre quem tem
  // acesso ao inbox. As conversas semeadas ficam sem responsável (fila inicial).
  await db.insert(assignmentSettings).values({ companyId: demo.id, mode: "round_robin" });

  // ---------------------------------------------------------------------------
  // Dados de apoio para as demais telas não nascerem vazias no ambiente de demo.
  // Cada bloco cobre uma funcionalidade que, sem semente, abriria em branco.
  // ---------------------------------------------------------------------------

  // Convênios e planos (Fase 7 §2): operadoras com que a clínica trabalha, para a
  // tabela de convênios e a geração de guias TISS já terem contexto. Nomes que não
  // colidem com os que os testes criam em runtime.
  const [insHapvida, insPorto, insNotre] = await db
    .insert(insurers)
    .values([
      { companyId: demo.id, name: "Hapvida", ansCode: "368253", active: true },
      { companyId: demo.id, name: "Porto Seguro Saúde", ansCode: "348520", active: true },
      { companyId: demo.id, name: "NotreDame Intermédica", ansCode: "359017", active: true },
    ])
    .returning({ id: insurers.id });
  const [planoHapvidaMix] = await db
    .insert(insurancePlans)
    .values([
      { companyId: demo.id, insurerId: insHapvida.id, name: "Hapvida Mix", code: "HP-MIX" },
      { companyId: demo.id, insurerId: insHapvida.id, name: "Hapvida Pleno", code: "HP-PLE" },
      { companyId: demo.id, insurerId: insPorto.id, name: "Porto Bronze", code: "PS-BRZ" },
      { companyId: demo.id, insurerId: insNotre.id, name: "GNDI Smart", code: "ND-SMT" },
    ])
    .returning({ id: insurancePlans.id });

  // Guias TISS (Fase 7 §2.3) e um lote de faturamento ao convênio (§2.4): duas
  // guias emitidas da Hapvida agrupadas num lote já enviado. Números baixos que não
  // colidem com os números altos que os testes de TISS usam.
  const [batchHapvida] = await db
    .insert(tissBatches)
    .values({
      companyId: demo.id,
      clinicId: centro.id,
      number: 1,
      insurerId: insHapvida.id,
      insurerName: "Hapvida",
      status: "sent",
      totalCents: 53000,
      settledCents: 0,
      guideCount: 2,
      sentAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000),
      createdBy: gerCentro.id,
      createdByName: gerCentro.name,
    })
    .returning({ id: tissBatches.id });
  const seededGuides = await db
    .insert(tissGuides)
    .values([
      {
        companyId: demo.id, clinicId: centro.id, number: 1, guideType: "consulta",
        patientId: p1.id, insurerId: insHapvida.id, insurancePlanId: planoHapvidaMix.id,
        insurerName: "Hapvida", planName: "Hapvida Mix", ansCode: "368253",
        authorizationCode: "AUT-2026-0001", beneficiaryCard: "0 123 456789012345 6",
        beneficiaryName: "Maria Silva", professionalId: drCentro.id, professionalName: drCentro.name,
        totalCents: 18000, status: "issued", issuedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000),
        batchId: batchHapvida.id, createdBy: gerCentro.id, createdByName: gerCentro.name,
      },
      {
        companyId: demo.id, clinicId: centro.id, number: 2, guideType: "sp_sadt",
        patientId: p4.id, insurerId: insHapvida.id, insurancePlanId: planoHapvidaMix.id,
        insurerName: "Hapvida", planName: "Hapvida Mix", ansCode: "368253",
        authorizationCode: "AUT-2026-0002", beneficiaryCard: "0 123 456789054321 0",
        beneficiaryName: "Carlos Mendes", professionalId: drCentro.id, professionalName: drCentro.name,
        totalCents: 35000, status: "issued", issuedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000),
        batchId: batchHapvida.id, createdBy: gerCentro.id, createdByName: gerCentro.name,
      },
    ])
    .returning({ id: tissGuides.id, number: tissGuides.number });
  for (const g of seededGuides) {
    if (g.number === 1) {
      await db.insert(tissGuideItems).values({ companyId: demo.id, guideId: g.id, tussCode: "10101012", description: "Consulta em consultório", quantity: 1, unitCents: 18000, totalCents: 18000 });
    } else {
      await db.insert(tissGuideItems).values([
        { companyId: demo.id, guideId: g.id, tussCode: "20103131", description: "Infiltração guiada", quantity: 1, unitCents: 30000, totalCents: 30000 },
        { companyId: demo.id, guideId: g.id, tussCode: "10101012", description: "Consulta", quantity: 1, unitCents: 5000, totalCents: 5000 },
      ]);
    }
  }

  // Contas a pagar (spec 9.2): despesas da própria clínica em estados variados —
  // uma em aberto a vencer, uma vencida, uma paga e uma recorrente mensal.
  await db.insert(payables).values([
    { companyId: demo.id, clinicId: centro.id, category: "Aluguel", supplier: "Imobiliária Central", description: "Aluguel da unidade Centro", amountCents: 850000, dueDate: isoDate(new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000)), status: "open", recurrence: "monthly", nextRunDate: isoDate(new Date(now.getTime() + 38 * 24 * 60 * 60 * 1000)), createdBy: gerCentro.id },
    { companyId: demo.id, clinicId: centro.id, category: "Energia", supplier: "Enel", description: "Conta de energia elétrica", amountCents: 142000, dueDate: isoDate(new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000)), status: "open", recurrence: "none", createdBy: gerCentro.id },
    { companyId: demo.id, clinicId: centro.id, category: "Materiais", supplier: "Cirúrgica Paulista", description: "Reposição de materiais cirúrgicos", amountCents: 96000, status: "paid", paidAt: new Date(now.getTime() - 4 * 24 * 60 * 60 * 1000), recurrence: "none", createdBy: gerCentro.id },
    { companyId: demo.id, clinicId: centro.id, category: "Software", supplier: "Contabilidade Online", description: "Honorários contábeis", amountCents: 70000, dueDate: isoDate(new Date(now.getTime() + 15 * 24 * 60 * 60 * 1000)), status: "open", recurrence: "monthly", nextRunDate: isoDate(new Date(now.getTime() + 45 * 24 * 60 * 60 * 1000)), createdBy: ownerCentro.id },
  ]);

  // Repasses do provedor (Asaas), para a conciliação financeira ter base (spec 9.2).
  await db.insert(settlements).values([
    { companyId: demo.id, clinicId: centro.id, provider: "asaas", reference: "Repasse 2026-0012", amountCents: 35000, settledAt: isoDate(new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000)), createdBy: gerCentro.id },
    { companyId: demo.id, clinicId: centro.id, provider: "asaas", reference: "Repasse 2026-0013", amountCents: 60000, settledAt: isoDate(new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000)), createdBy: gerCentro.id },
  ]);

  // Linha do tempo auditada das cobranças (spec 9.1/9.4): cada cobrança semeada
  // ganha seus eventos de estado, para o detalhe da cobrança não abrir vazio.
  const payPaid = seededPayments.find((p) => p.status === "paid");
  const payPending = seededPayments.find((p) => p.patientId === p2.id);
  const payOverdue = seededPayments.find((p) => p.patientId === p4.id);
  if (payPaid) {
    await db.insert(paymentEvents).values([
      { companyId: demo.id, paymentId: payPaid.id, type: "created", label: "Cobrança criada", detail: "Consulta de retorno", amountCents: 35000, actorId: secCentro.id, actorName: secCentro.name, createdAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) },
      { companyId: demo.id, paymentId: payPaid.id, type: "sent", label: "Link enviado ao paciente", channel: "whatsapp", actorId: secCentro.id, actorName: secCentro.name, createdAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000 + 3600000) },
      { companyId: demo.id, paymentId: payPaid.id, type: "paid", label: "Recebido no caixa", detail: "Pix", amountCents: 35000, channel: "pix", actorName: "Asaas", createdAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000) },
      { companyId: demo.id, paymentId: payPaid.id, type: "reconciled", label: "Conciliado com o repasse", detail: "Repasse 2026-0012", amountCents: 35000, actorName: "Sistema", createdAt: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000) },
    ]);
  }
  if (payPending) {
    await db.insert(paymentEvents).values([
      { companyId: demo.id, paymentId: payPending.id, type: "created", label: "Cobrança criada", detail: "Primeira consulta", amountCents: 40000, actorId: secCentro.id, actorName: secCentro.name, createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000) },
      { companyId: demo.id, paymentId: payPending.id, type: "sent", label: "Link enviado ao paciente", channel: "whatsapp", actorId: secCentro.id, actorName: secCentro.name, createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000 + 1800000) },
      { companyId: demo.id, paymentId: payPending.id, type: "viewed", label: "Link visualizado pelo paciente", actorName: "Paciente", createdAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000) },
    ]);
  }
  if (payOverdue) {
    await db.insert(paymentEvents).values([
      { companyId: demo.id, paymentId: payOverdue.id, type: "created", label: "Cobrança criada", detail: "Infiltração guiada", amountCents: 60000, actorId: secCentro.id, actorName: secCentro.name, createdAt: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000) },
      { companyId: demo.id, paymentId: payOverdue.id, type: "sent", label: "Boleto enviado ao paciente", channel: "email", actorId: secCentro.id, actorName: secCentro.name, createdAt: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000 + 3600000) },
      { companyId: demo.id, paymentId: payOverdue.id, type: "overdue", label: "Cobrança vencida", detail: "Boleto não compensado", actorName: "Sistema", createdAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000) },
    ]);
  }

  // Públicos e campanhas (spec 12.5): um público salvo e campanhas em estados
  // variados, para o módulo de campanhas não nascer vazio.
  const [segInativos] = await db
    .insert(segments)
    .values([
      { companyId: demo.id, clinicId: centro.id, name: "Pacientes sem retorno há 6 meses", description: "Para reativação de retorno.", definition: { lastVisitBeforeDays: 180 }, createdBy: ownerCentro.id },
      { companyId: demo.id, clinicId: centro.id, name: "Aniversariantes do mês", description: "Felicitações e convite de check-up.", definition: { birthdayThisMonth: true }, createdBy: ownerCentro.id },
    ])
    .returning({ id: segments.id });
  const [campRetorno] = await db
    .insert(campaigns)
    .values([
      { companyId: demo.id, clinicId: centro.id, name: "Reativação de retornos", channel: "whatsapp", body: "Olá! Faz um tempo que não cuidamos de você. Que tal agendar um retorno?", segmentId: segInativos.id, status: "sent", startedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000), finishedAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000 + 600000), createdBy: ownerCentro.id },
      { companyId: demo.id, clinicId: centro.id, name: "Check-up de fim de ano", channel: "email", subject: "Agende seu check-up", body: "Garanta seu horário para o check-up anual.", status: "draft", createdBy: ownerCentro.id },
    ])
    .returning({ id: campaigns.id });
  await db.insert(campaignRecipients).values([
    { companyId: demo.id, campaignId: campRetorno.id, patientId: p1.id, toAddress: p1.phone, status: "delivered", sentAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, campaignId: campRetorno.id, patientId: p4.id, toAddress: "5562999990004", status: "replied", sentAt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000), repliedAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, campaignId: campRetorno.id, patientId: p5.id, toAddress: "5562999990005", status: "skipped", skipReason: "Paciente sem consentimento" },
  ]);

  // Salas e feriados (spec 14.1/14.3) na unidade Shopping — a unidade Centro é
  // usada pelos testes do editor de disponibilidade (remoção pelo último item),
  // então semeamos na outra unidade para a funcionalidade ter dados sem conflito.
  await db.insert(rooms).values([
    { companyId: demo.id, clinicId: shopping.id, name: "Consultório 1", active: true },
    { companyId: demo.id, clinicId: shopping.id, name: "Consultório 2", active: true },
    { companyId: demo.id, clinicId: shopping.id, name: "Sala de procedimentos", active: true },
  ]);
  await db.insert(clinicHolidays).values([
    { companyId: demo.id, clinicId: shopping.id, date: "2026-12-25", name: "Natal" },
    { companyId: demo.id, clinicId: shopping.id, date: "2027-01-01", name: "Confraternização Universal" },
    { companyId: demo.id, clinicId: shopping.id, date: "2027-04-21", name: "Tiradentes" },
  ]);

  // Modelos de receita (spec 8.3) e de documento (Fase 7 §4.4), além de documentos
  // clínicos já emitidos, para o prontuário não abrir essas abas vazias.
  await db.insert(prescriptionTemplates).values([
    { companyId: demo.id, name: "Analgesia pós-procedimento", items: [{ drug: "Dipirona 1g", instruction: "1 comprimido de 6/6h se dor" }, { drug: "Paracetamol 750mg", instruction: "1 comprimido de 8/8h se dor" }], createdBy: drCentro.id },
    { companyId: demo.id, name: "Anti-inflamatório padrão", items: [{ drug: "Ibuprofeno 600mg", instruction: "1 comprimido de 8/8h após refeições por 5 dias" }], createdBy: drCentro.id },
  ]);
  const [tplAtestado, tplDeclaracao] = await db
    .insert(documentTemplates)
    .values([
      { companyId: demo.id, kind: "certificate", title: "Atestado médico", body: "Atesto para os devidos fins que {{paciente}} esteve em atendimento nesta data ({{data}}), devendo permanecer afastado(a) de suas atividades por ___ dia(s). {{profissional}} - {{clinica}}.", createdBy: drCentro.id, createdByName: drCentro.name },
      { companyId: demo.id, kind: "declaration", title: "Declaração de comparecimento", body: "Declaro que {{paciente}} compareceu a atendimento nesta clínica em {{data}}. {{profissional}} - {{clinica}}.", createdBy: drCentro.id, createdByName: drCentro.name },
    ])
    .returning({ id: documentTemplates.id });
  await db.insert(clinicalDocuments).values([
    { companyId: demo.id, clinicId: centro.id, patientId: p1.id, templateId: tplAtestado.id, kind: "certificate", title: "Atestado médico", body: "Atesto para os devidos fins que Maria Silva esteve em atendimento nesta data, devendo permanecer afastada de suas atividades por 2 dias.", status: "issued", issuedBy: drCentro.id, issuedByName: drCentro.name, createdAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, clinicId: centro.id, patientId: p4.id, templateId: tplDeclaracao.id, kind: "declaration", title: "Declaração de comparecimento", body: "Declaro que Carlos Mendes compareceu a atendimento nesta clínica.", status: "issued", issuedBy: drCentro.id, issuedByName: drCentro.name, createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000) },
  ]);

  // Odontograma (Fase 7 §4.3): alguns lançamentos da Maria em dentes que os testes
  // de odontograma não usam (eles operam no dente 11).
  await db.insert(dentalEntries).values([
    { companyId: demo.id, clinicId: centro.id, patientId: p1.id, tooth: "16", condition: "restored", surface: "O", note: "Restauração em resina.", performedBy: drCentro.id, performedByName: drCentro.name },
    { companyId: demo.id, clinicId: centro.id, patientId: p1.id, tooth: "36", condition: "caries", surface: "OD", note: "Cárie a tratar.", performedBy: drCentro.id, performedByName: drCentro.name },
    { companyId: demo.id, clinicId: centro.id, patientId: p1.id, tooth: "24", condition: "healthy", performedBy: drCentro.id, performedByName: drCentro.name },
  ]);

  // Pacotes de sessões (Fase 7 §4.2) para pacientes que os testes de pacote não
  // visitam (eles usam a Maria), com consumo parcial registrado.
  const [pkgFisio] = await db
    .insert(sessionPackages)
    .values([
      { companyId: demo.id, clinicId: centro.id, patientId: p5.id, serviceId: infiltracaoService?.id ?? null, name: "Fisioterapia - 10 sessões", totalSessions: 10, usedSessions: 3, priceCents: 90000, status: "active", note: "Pós-operatório de joelho.", createdBy: gerCentro.id, createdByName: gerCentro.name },
      { companyId: demo.id, clinicId: centro.id, patientId: p4.id, name: "Infiltração - 3 sessões", totalSessions: 3, usedSessions: 3, priceCents: 180000, status: "completed", createdBy: gerCentro.id, createdByName: gerCentro.name },
    ])
    .returning({ id: sessionPackages.id });
  await db.insert(sessionPackageUses).values([
    { companyId: demo.id, packageId: pkgFisio.id, note: "Sessão 1 - avaliação e mobilização.", performedBy: drCentro.id, performedByName: drCentro.name, createdAt: new Date(now.getTime() - 20 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, packageId: pkgFisio.id, note: "Sessão 2 - fortalecimento.", performedBy: drCentro.id, performedByName: drCentro.name, createdAt: new Date(now.getTime() - 13 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, packageId: pkgFisio.id, note: "Sessão 3 - progressão de carga.", performedBy: drCentro.id, performedByName: drCentro.name, createdAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000) },
  ]);

  // Diagnósticos estruturados (CID) e um adendo datado nos atendimentos assinados
  // da Maria (spec 8.2), para o prontuário mostrar o registro completo.
  const signedEncs = seededEncounters.filter((e) => e.status === "signed");
  if (signedEncs[0]) {
    await db.insert(encounterDiagnoses).values([
      { companyId: demo.id, clinicId: centro.id, encounterId: signedEncs[0].id, code: "M54.5", label: "Dor lombar baixa" },
      { companyId: demo.id, clinicId: centro.id, encounterId: signedEncs[0].id, code: "I10", label: "Hipertensão essencial" },
    ]);
  }
  if (signedEncs[1]) {
    await db.insert(encounterDiagnoses).values({ companyId: demo.id, clinicId: centro.id, encounterId: signedEncs[1].id, code: "M54.5", label: "Dor lombar baixa em melhora" });
    await db.insert(encounterAddenda).values({ companyId: demo.id, clinicId: centro.id, encounterId: signedEncs[1].id, authorId: drCentro.id, authorName: drCentro.name, text: "Paciente retornou contato por telefone confirmando melhora progressiva. Mantida a conduta.", createdAt: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000) });
  }

  // Nota interna e etiqueta na conversa do Carlos (conv2); a conversa da Ana (conv1)
  // é usada pelos testes de inbox, então fica intocada.
  await db.insert(waConversationNotes).values({
    companyId: demo.id, conversationId: conv2.id, authorId: secCentro.id, authorName: secCentro.name,
    body: "Paciente prefere contato no período da tarde. Já confirmou a consulta de amanhã.",
  });
  await db.insert(waConversationTags).values({ companyId: demo.id, conversationId: conv2.id, tagId: tagConvenio.id });

  // Comentários de tarefa (spec 10): a conversa interna de uma tarefa.
  await db.insert(taskComments).values([
    { taskId: tResult.id, authorId: drCentro.id, authorName: drCentro.name, body: "Laudo lido. Resultado dentro do esperado, vou ligar para a paciente.", createdAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000) },
    { taskId: tResult.id, authorId: gerCentro.id, authorName: gerCentro.name, body: "Combinado. Deixe registrado no prontuário depois do contato.", createdAt: new Date(now.getTime() - 20 * 60 * 60 * 1000) },
    { taskId: tFollow.id, authorId: drCentro.id, authorName: drCentro.name, body: "Paciente em recuperação, sem queixas novas.", createdAt: new Date(now.getTime() - 4 * 60 * 60 * 1000) },
  ]);

  // Linha do tempo do contato (spec 14.3): eventos manuais da Maria, além dos que
  // vêm das tabelas próprias (consultas, cobranças, mensagens).
  await db.insert(contactEvents).values([
    { companyId: demo.id, clinicId: centro.id, patientId: p1.id, actorId: secCentro.id, actorName: secCentro.name, kind: "note", detail: "Paciente relatou preferência por horários pela manhã.", createdAt: new Date(now.getTime() - 25 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, clinicId: centro.id, patientId: p1.id, actorId: drCentro.id, actorName: drCentro.name, kind: "lifecycle", detail: "Paciente convertido para atendido após a primeira consulta.", createdAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, clinicId: centro.id, patientId: p4.id, actorId: secCentro.id, actorName: secCentro.name, kind: "stage_change", detail: "Movido de lead para contato.", createdAt: new Date(now.getTime() - 5 * 24 * 60 * 60 * 1000) },
  ]);

  // Eventos de conversão Meta CAPI (Fase 7 §5): já enviados, para o painel de
  // conversões não nascer vazio.
  await db.insert(metaCapiEvents).values([
    { companyId: demo.id, eventName: "Lead", patientId: p3.id, status: "sent", sourceType: "contact", sourceId: p3.id, createdAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000), sentAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000 + 60000) },
    { companyId: demo.id, eventName: "Schedule", patientId: p2.id, status: "sent", sourceType: "appointment", sourceId: p2Appt?.id ?? null, createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000), sentAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000 + 60000) },
    { companyId: demo.id, eventName: "Purchase", patientId: p1.id, valueCents: 35000, status: "sent", sourceType: "payment", createdAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000), sentAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000 + 60000) },
  ]);

  // Caixa de avisos (spec 5.4): alguns avisos do dono, um já lido e outros não.
  await db.insert(notifications).values([
    { companyId: demo.id, clinicId: centro.id, userId: ownerCentro.id, event: "task_assigned", title: "Nova tarefa atribuída", body: "Preparar relatório de retorno de pacientes.", href: "/tarefas", entityType: "task", dedupeKey: "seed-notif-1", createdAt: new Date(now.getTime() - 3 * 60 * 60 * 1000) },
    { companyId: demo.id, clinicId: centro.id, userId: ownerCentro.id, event: "payment_overdue", title: "Cobrança vencida", body: "Infiltração guiada de Carlos Mendes está vencida.", href: "/financeiro", entityType: "payment", dedupeKey: "seed-notif-2", createdAt: new Date(now.getTime() - 26 * 60 * 60 * 1000) },
    { companyId: demo.id, clinicId: centro.id, userId: ownerCentro.id, event: "stock_low", title: "Estoque baixo", body: "Corticoide injetável abaixo do nível mínimo.", href: "/configuracoes/estoque", entityType: "stock", dedupeKey: "seed-notif-3", readAt: new Date(now.getTime() - 40 * 60 * 60 * 1000), createdAt: new Date(now.getTime() - 48 * 60 * 60 * 1000) },
  ]);

  // Papéis personalizados (spec 14.8): perfis de permissão montados pela clínica.
  await db.insert(roles).values([
    { companyId: demo.id, name: "Recepção avançada", capabilities: ["patients.read", "patients.write", "agenda.read", "agenda.write", "inbox.read", "inbox.write", "finance.read"] },
    { companyId: demo.id, name: "Financeiro", capabilities: ["finance.read", "finance.write", "reports.read", "patients.read"] },
  ]);

  // Trilha de auditoria (spec 14.8): eventos passados de acesso e mudança, para a
  // tela de auditoria não abrir vazia (sempre no passado — nunca datas futuras).
  await db.insert(auditLogs).values([
    { companyId: demo.id, actorId: ownerCentro.id, actorName: ownerCentro.name, action: "role.update", targetType: "user", targetId: secCentro.id, targetLabel: "Secretária Centro", detail: "Concedeu o papel 'Recepção avançada'.", createdAt: new Date(now.getTime() - 9 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, actorId: drCentro.id, actorName: drCentro.name, action: "record.view", targetType: "patient", targetId: p1.id, targetLabel: "Maria Silva", detail: "Abriu o prontuário da paciente.", createdAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, actorId: gerCentro.id, actorName: gerCentro.name, action: "finance.export", targetType: "report", targetLabel: "Recebido por meio de pagamento", detail: "Exportou o relatório em CSV.", createdAt: new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000) },
    { companyId: demo.id, actorId: null, actorName: "Sistema", action: "access.denied", targetType: "patient", targetId: p3.id, targetLabel: "Ana Costa", detail: "Tentativa de acesso fora do escopo da clínica.", createdAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000) },
  ]);

  // Preferência de relatórios do dono (spec 13.1): um relatório fixado, para a
  // home de relatórios abrir com a seção 'Fixados'.
  await db.insert(reportPreferences).values({
    userId: ownerCentro.id,
    companyId: demo.id,
    pinned: ["comercial-funil"],
    recent: ["financeiro-recebimentos"],
    defaultRange: "30d",
    defaultClinicId: centro.id,
  });

  console.log("Seed concluído.");
  console.log("Operador: admin@ophex.test / operador1234 (e suporte@ophex.test).");
  console.log("Login: dono@demo.test / demo1234 (e admin.centro@, medico@, secretaria@).");
  console.log("Isolamento: dono@outra.test / demo1234 (não deve ver dados da Clínica Demo).");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
