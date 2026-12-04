import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  date,
  integer,
  pgEnum,
  index,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

// Papel do usuário dentro da empresa.
export const roleEnum = pgEnum("role", ["owner", "admin", "doctor", "secretary"]);

// Estado de um agendamento.
export const apptStatusEnum = pgEnum("appt_status", [
  "scheduled",
  "confirmed",
  "done",
  "canceled",
  "no_show",
]);

// Etapa do paciente no funil (CRM).
export const patientStageEnum = pgEnum("patient_stage", [
  "lead",
  "contacted",
  "scheduled",
  "attended",
  "follow_up",
]);

// Direção de uma mensagem de WhatsApp.
export const waDirectionEnum = pgEnum("wa_direction", ["in", "out"]);

// Forma e estado de uma cobrança.
export const paymentMethodEnum = pgEnum("payment_method", ["pix", "card", "boleto"]);
export const paymentStatusEnum = pgEnum("payment_status", ["pending", "paid", "canceled"]);

// Gatilho de uma automação.
export const automationTriggerEnum = pgEnum("automation_trigger", [
  "appointment_reminder",
  "post_visit_followup",
  "birthday",
  "lead_reactivation",
  "no_show_recovery",
]);

// Empresa = o inquilino (tenant) de topo. Um dono pode ter várias clínicas.
export const companies = pgTable("companies", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// Clínica / unidade, pertence a uma empresa.
export const clinics = pgTable(
  "clinics",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("clinics_company_idx").on(t.companyId)],
);

// Usuário do sistema. clinicId nulo = acesso a todas as clínicas da empresa (ex.: dono).
export const users = pgTable(
  "users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id").references(() => clinics.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    email: text("email").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: roleEnum("role").notNull().default("secretary"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("users_email_unique").on(t.email),
    index("users_company_idx").on(t.companyId),
  ],
);

// Paciente, sempre vinculado a uma empresa e a uma clínica.
export const patients = pgTable(
  "patients",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    phone: text("phone"),
    birthDate: date("birth_date"),
    notes: text("notes"),
    stage: patientStageEnum("stage").notNull().default("lead"),
    source: text("source"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("patients_company_idx").on(t.companyId),
    index("patients_clinic_idx").on(t.clinicId),
  ],
);

// Agendamento.
export const appointments = pgTable(
  "appointments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    doctorId: uuid("doctor_id").references(() => users.id, { onDelete: "set null" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    status: apptStatusEnum("status").notNull().default("scheduled"),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("appts_company_idx").on(t.companyId),
    index("appts_clinic_idx").on(t.clinicId),
    index("appts_starts_idx").on(t.startsAt),
  ],
);

// Atendimento clínico (prontuário). Uma linha por consulta registrada.
export const encounters = pgTable(
  "encounters",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    doctorId: uuid("doctor_id").references(() => users.id, { onDelete: "set null" }),
    happenedAt: timestamp("happened_at", { withTimezone: true }).defaultNow().notNull(),
    complaint: text("complaint"),
    notes: text("notes"),
    diagnosis: text("diagnosis"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("enc_company_idx").on(t.companyId),
    index("enc_patient_idx").on(t.patientId),
  ],
);

// Conversa de WhatsApp (inbox compartilhado da clínica).
export const waConversations = pgTable(
  "wa_conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
    contactName: text("contact_name").notNull(),
    phone: text("phone").notNull(),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }).defaultNow().notNull(),
    unread: boolean("unread").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("wac_company_idx").on(t.companyId),
    index("wac_clinic_idx").on(t.clinicId),
  ],
);

export const waMessages = pgTable(
  "wa_messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => waConversations.id, { onDelete: "cascade" }),
    direction: waDirectionEnum("direction").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("wam_conv_idx").on(t.conversationId)],
);

// Cobrança (pagamento do paciente).
export const payments = pgTable(
  "payments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "set null" }),
    description: text("description").notNull(),
    amountCents: integer("amount_cents").notNull(),
    method: paymentMethodEnum("method").notNull().default("pix"),
    status: paymentStatusEnum("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
  },
  (t) => [
    index("pay_company_idx").on(t.companyId),
    index("pay_clinic_idx").on(t.clinicId),
  ],
);

// Automação / follow-up.
export const automations = pgTable(
  "automations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    trigger: automationTriggerEnum("trigger").notNull(),
    delayHours: integer("delay_hours"),
    message: text("message"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("auto_company_idx").on(t.companyId)],
);

export const companiesRelations = relations(companies, ({ many }) => ({
  clinics: many(clinics),
  users: many(users),
}));

export const clinicsRelations = relations(clinics, ({ one, many }) => ({
  company: one(companies, { fields: [clinics.companyId], references: [companies.id] }),
  patients: many(patients),
}));

export const appointmentsRelations = relations(appointments, ({ one }) => ({
  patient: one(patients, { fields: [appointments.patientId], references: [patients.id] }),
  doctor: one(users, { fields: [appointments.doctorId], references: [users.id] }),
  clinic: one(clinics, { fields: [appointments.clinicId], references: [clinics.id] }),
}));

export type Role = (typeof roleEnum.enumValues)[number];
export type ApptStatus = (typeof apptStatusEnum.enumValues)[number];
