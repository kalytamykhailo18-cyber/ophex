import "dotenv/config";
import bcrypt from "bcryptjs";
import { db } from "./index";
import {
  companies,
  clinics,
  users,
  patients,
  appointments,
  encounters,
  waConversations,
  waMessages,
  payments,
  automations,
} from "./schema";

async function main() {
  console.log("Limpando dados antigos...");
  await db.delete(waMessages);
  await db.delete(waConversations);
  await db.delete(payments);
  await db.delete(automations);
  await db.delete(encounters);
  await db.delete(appointments);
  await db.delete(patients);
  await db.delete(users);
  await db.delete(clinics);
  await db.delete(companies);

  const pass = await bcrypt.hash("demo1234", 10);

  // Empresa principal com duas clínicas.
  const [demo] = await db
    .insert(companies)
    .values({ name: "Clínica Demo" })
    .returning();

  const [centro, shopping] = await db
    .insert(clinics)
    .values([
      { companyId: demo.id, name: "Unidade Centro" },
      { companyId: demo.id, name: "Unidade Shopping" },
    ])
    .returning();

  const [, , drCentro] = await db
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
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Secretária Centro",
        email: "secretaria@demo.test",
        passwordHash: pass,
        role: "secretary",
      },
    ])
    .returning();

  // Segunda empresa, para provar o isolamento entre inquilinos.
  const [outra] = await db
    .insert(companies)
    .values({ name: "Outra Empresa" })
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

  // Pacientes, distribuídos pelas etapas do funil (CRM).
  const [p1, p2, p3, p4] = await db
    .insert(patients)
    .values([
      {
        companyId: demo.id,
        clinicId: centro.id,
        name: "Maria Silva",
        phone: "5562999990001",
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

  // Agendamentos de hoje.
  const now = new Date();
  const at = (h: number, m = 0) => {
    const d = new Date(now);
    d.setHours(h, m, 0, 0);
    return d;
  };
  await db.insert(appointments).values([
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
  ]);

  // Prontuário: alguns atendimentos registrados para a Maria.
  await db.insert(encounters).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      doctorId: drCentro.id,
      happenedAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
      complaint: "Dor lombar há 3 semanas, pior ao fim do dia.",
      notes: "Exame físico sem déficit neurológico. Solicitado raio-x. Orientado alongamento.",
      diagnosis: "Lombalgia mecânica (CID M54.5)",
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      doctorId: drCentro.id,
      happenedAt: new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000),
      complaint: "Retorno, melhora parcial da dor.",
      notes: "Raio-x sem alterações significativas. Mantida conduta, fisioterapia iniciada.",
      diagnosis: "Lombalgia mecânica em melhora",
    },
  ]);

  // WhatsApp: conversas de exemplo no inbox.
  const [conv1, conv2] = await db
    .insert(waConversations)
    .values([
      {
        companyId: demo.id,
        clinicId: centro.id,
        patientId: p3.id,
        contactName: "Ana Costa",
        phone: "5562999990003",
        unread: true,
        lastMessageAt: new Date(now.getTime() - 20 * 60 * 1000),
      },
      {
        companyId: demo.id,
        clinicId: centro.id,
        patientId: p4.id,
        contactName: "Carlos Mendes",
        phone: "5562999990004",
        unread: false,
        lastMessageAt: new Date(now.getTime() - 3 * 60 * 60 * 1000),
      },
    ])
    .returning();

  await db.insert(waMessages).values([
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
  await db.insert(payments).values([
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p1.id,
      description: "Consulta de retorno",
      amountCents: 35000,
      method: "pix",
      status: "paid",
      paidAt: new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000),
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p2.id,
      description: "Primeira consulta",
      amountCents: 40000,
      method: "card",
      status: "pending",
    },
    {
      companyId: demo.id,
      clinicId: centro.id,
      patientId: p4.id,
      description: "Infiltração guiada",
      amountCents: 60000,
      method: "boleto",
      status: "pending",
    },
  ]);

  // Automações de exemplo.
  await db.insert(automations).values([
    {
      companyId: demo.id,
      name: "Lembrete 24h antes",
      trigger: "appointment_reminder",
      delayHours: 24,
      message: "Olá! Lembrete da sua consulta amanhã. Responda SIM para confirmar.",
      active: true,
    },
    {
      companyId: demo.id,
      name: "Follow-up pós consulta",
      trigger: "post_visit_followup",
      delayHours: 48,
      message: "Como você está se sentindo após a consulta? Estamos à disposição.",
      active: true,
    },
    {
      companyId: demo.id,
      name: "Reativar lead parado",
      trigger: "lead_reactivation",
      delayHours: 168,
      message: "Oi! Vi que você teve interesse em agendar. Posso te ajudar com um horário?",
      active: false,
    },
  ]);

  console.log("Seed concluído.");
  console.log("Login: dono@demo.test / demo1234 (e admin.centro@, medico@, secretaria@).");
  console.log("Isolamento: dono@outra.test / demo1234 (não deve ver dados da Clínica Demo).");
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
