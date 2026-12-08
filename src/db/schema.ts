import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  date,
  integer,
  jsonb,
  pgEnum,
  index,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";

// Papel-base do usuário dentro da empresa. Define a semântica do cargo
// (ex.: "doctor" é quem assina atendimentos; "owner" é dono da conta e nunca
// pode ser travado para fora). As permissões de módulo podem ser refinadas por
// um papel personalizado (tabela `roles`); ver src/lib/rbac.ts.
export const roleEnum = pgEnum("role", ["owner", "admin", "manager", "doctor", "secretary"]);

// Estado de um agendamento.
export const apptStatusEnum = pgEnum("appt_status", [
  "scheduled",
  "pending_payment",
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

// Particular x convênio, e estado de consentimento LGPD do contato.
export const payerTypeEnum = pgEnum("payer_type", ["private", "insurance"]);
export const consentStatusEnum = pgEnum("consent_status", ["unknown", "granted", "withdrawn"]);

// Forma e estado de uma cobrança.
export const paymentMethodEnum = pgEnum("payment_method", ["pix", "card", "boleto"]);
// Ciclo completo da cobrança (spec 9.1/9.4). pending = pronta/aguardando envio;
// os estados ricos (enviado, aguardando, falha, parcial, expirada, disputa) são
// transições a partir dela. Os quatro primeiros são legados e preservados.
export const paymentStatusEnum = pgEnum("payment_status", [
  "pending",
  "paid",
  "canceled",
  "refunded",
  "sent",
  "awaiting",
  "partially_paid",
  "failed",
  "expired",
  "in_dispute",
  "partially_refunded",
]);
// Contas a pagar (spec 9.2): estado e recorrência de uma despesa da clínica.
export const payableStatusEnum = pgEnum("payable_status", ["open", "paid", "canceled"]);
export const payableRecurrenceEnum = pgEnum("payable_recurrence", ["none", "weekly", "monthly"]);

// Assinatura da própria clínica no Ophex (spec 9.3), cobrada via Stripe.
export const subscriptionPlanEnum = pgEnum("subscription_plan", ["essencial", "profissional", "premium"]);
export const subscriptionStatusEnum = pgEnum("subscription_status", ["trialing", "active", "past_due", "canceled", "suspended"]);
export const invoiceStatusEnum = pgEnum("invoice_status", ["open", "paid", "failed", "void"]);

// Tarefas e atividades (spec 10): a rede de segurança do trabalho humano.
export const taskStatusEnum = pgEnum("task_status", ["todo", "doing", "done"]);
export const taskPriorityEnum = pgEnum("task_priority", ["low", "normal", "high", "urgent"]);
export const taskTypeEnum = pgEnum("task_type", ["callback", "follow_up", "document", "result_review", "internal"]);
// Origem da tarefa: criada por pessoa, por automação, por evento clínico ou pelo sistema.
export const taskSourceEnum = pgEnum("task_source", ["user", "automation", "clinical", "system"]);
export const taskRecurrenceEnum = pgEnum("task_recurrence", ["none", "weekly", "monthly"]);

// Agentes de IA (spec 11): o diferenciador. Configurados em linguagem simples,
// editados como rascunho, testados em sandbox sem efeito real, e só então
// publicados (com versões e rollback). A IA nunca escreve no banco a partir de
// texto livre: ela chama ações de backend (as "tools") que o backend valida.
export const aiAgentStatusEnum = pgEnum("ai_agent_status", ["draft", "published", "paused"]);
export const aiAgentRoleEnum = pgEnum("ai_agent_role", ["reception", "sales", "follow_up", "support"]);
export const aiModelTierEnum = pgEnum("ai_model_tier", ["economical", "balanced", "highest"]);

// Base de conhecimento (spec 11.3): fontes reais da clínica para a IA responder
// de forma fundamentada, atualizáveis sem programador. Nesta fatia a "ingestão"
// (extração/index) é simulada e rotulada como tal (Fase 4 = real).
export const kbSourceTypeEnum = pgEnum("kb_source_type", ["file", "text", "faq", "link"]);
export const kbSourceStatusEnum = pgEnum("kb_source_status", ["processing", "ready", "failed", "outdated", "disabled"]);
export const kbScopeEnum = pgEnum("kb_scope", ["tenant", "agents"]);

// Chatbot de menu (spec 11.6): a alternativa estruturada, SEM IA. Nós de menu,
// ação (confirmada pelo backend) e passagem para humano. Reaproveita o enum de
// status de agente (draft/published/paused).
export const chatbotNodeKindEnum = pgEnum("chatbot_node_kind", ["message", "action", "handoff"]);

// Uso e custo de IA (spec 11.7): cada evento = uma conversa atendida por IA, com
// nº de requisições, o nível de modelo usado (roteamento) e o custo estimado em
// centavos. Alimenta o painel de custo (prioridade declarada do dono).
export const aiUsageChannelEnum = pgEnum("ai_usage_channel", ["whatsapp", "instagram", "email"]);

// Roteamento de modelo e controle de custo (spec 11.8). O dial principal em
// linguagem de resultado (favorecer custo / equilíbrio / favorecer qualidade) e
// a profundidade de recuperação de conhecimento. Os níveis por tarefa reusam
// aiModelTierEnum.
export const aiRoutingPreferenceEnum = pgEnum("ai_routing_preference", ["favor_cost", "balanced", "favor_quality"]);
export const aiRetrievalDepthEnum = pgEnum("ai_retrieval_depth", ["minimal", "standard", "generous"]);

// Atribuição de canal e cobertura (spec 11.9): como cada canal é atendido numa
// janela de horário. "unassigned" cai para a fila humana (nunca silêncio).
export const aiChannelModeEnum = pgEnum("ai_channel_mode", [
  "unassigned", // sem definição → fila humana
  "ai_agent", // um agente de IA responde
  "menu_chatbot", // um fluxo de menu responde
  "human_only", // só atendente humano
  "ai_oversight", // IA responde com revisão humana
]);

// Monitoramento de conversas de IA (spec 11.5). Desfecho de uma conversa
// atendida pela IA; alimenta os chips de resultado e a visão agregada.
export const aiConversationOutcomeEnum = pgEnum("ai_conversation_outcome", [
  "booked", // agendou
  "paid", // pagou
  "handed_off", // passou para humano
  "resolved", // resolvido pela IA
  "dropped", // paciente abandonou
  "error", // erro técnico
]);
// Quem falou em cada turno do transcript.
export const aiConvTurnRoleEnum = pgEnum("ai_conv_turn_role", ["patient", "agent", "system"]);

// Anotação de um turno do agente no transcript monitorado: espelha o SandboxTurn
// (fluxo usado, conhecimento recuperado, ferramenta chamada + resultado real,
// guardrail acionado, ponto de handoff). Guardada como jsonb para o detalhe
// mostrar exatamente o que causou cada resposta (spec 11.5).
export type ConvTurnAnnotation = {
  flow?: string;
  flowLabel?: string;
  retrieved?: string[];
  tool?: { key: string; label: string; args?: string; result?: string; blocked?: boolean };
  guardrail?: string;
  handoff?: boolean;
  error?: string;
};

// Tipo de evento na linha do tempo auditada de uma cobrança (spec 9.1 "event timeline").
export const paymentEventEnum = pgEnum("payment_event", [
  "created",
  "sent",
  "viewed",
  "awaiting",
  "paid",
  "partial_paid",
  "failed",
  "overdue",
  "expired",
  "canceled",
  "refunded",
  "partial_refunded",
  "disputed",
  "reconciled",
  "note",
]);

// Regra de pré-pagamento de um serviço (spec 14.6): nenhum, opcional ou exigido
// (a consulta só confirma após o pagamento).
export const prepayRuleEnum = pgEnum("prepay_rule", ["none", "optional", "required"]);

// Prontuário (spec 8): sexo biológico do paciente (cabeçalho de segurança),
// estado de um problema/condição na lista de problemas e estado de um
// medicamento na reconciliação de medicações.
export const patientSexEnum = pgEnum("patient_sex", ["female", "male", "other", "unspecified"]);
export const problemStatusEnum = pgEnum("problem_status", ["active", "resolved"]);
export const medicationStatusEnum = pgEnum("medication_status", ["current", "stopped"]);

// Estado de um atendimento (spec 8.2): rascunho (editável, autossalvo) x assinado
// (bloqueado; só admite adendo datado). A integridade clínica nunca é otimista.
export const encounterStatusEnum = pgEnum("encounter_status", ["draft", "signed"]);

// Estado de uma receita (spec 8.3). A assinatura legal (Memed/ICP-Brasil) é
// externa: a receita fica "assinatura pendente" até o provedor confirmar
// (assinada) ou falhar (assinatura falhou, com retry). Nada inválido é enviado.
export const prescriptionStatusEnum = pgEnum("prescription_status", [
  "draft",
  "signature_pending",
  "signed",
  "signature_failed",
  "canceled",
]);

// Ciclo de vida de um pedido de exame (spec 8.4) e sua prioridade.
export const examStatusEnum = pgEnum("exam_status", [
  "requested",
  "collected",
  "result_pending",
  "result_received",
  "reviewed",
]);
export const examPriorityEnum = pgEnum("exam_priority", ["routine", "priority", "urgent"]);

// Documentos e anexos clínicos (spec 8.6).
export const documentKindEnum = pgEnum("document_kind", ["pdf", "image", "text", "other"]);
// Origem do documento: enviado (upload manual), recebido (do inbox do paciente),
// gerado (produzido pelo sistema, ex.: receita/laudo).
export const documentSourceEnum = pgEnum("document_source", ["uploaded", "inbox", "generated"]);

// Favoritos clínicos reutilizáveis (spec 8.8).
export const favoriteKindEnum = pgEnum("favorite_kind", ["medication", "procedure"]);

// Estado do rascunho de IA de um atendimento (spec 8.9).
export const aiDraftStatusEnum = pgEnum("ai_draft_status", ["empty", "ready", "accepted", "discarded"]);

// Encaminhamento (spec 8.10): interno (a outro profissional da clínica) ou
// externo (documento para imprimir/enviar, tratado como uma receita).
export const referralTypeEnum = pgEnum("referral_type", ["internal", "external"]);
// Ciclo de vida: enviado -> aceito -> concluído; ou recusado/devolvido, que
// notificam o profissional que encaminhou.
export const referralStatusEnum = pgEnum("referral_status", ["sent", "accepted", "completed", "declined", "returned"]);

// Gatilho de uma automação.
export const automationTriggerEnum = pgEnum("automation_trigger", [
  "appointment_reminder",
  "post_visit_followup",
  "birthday",
  "lead_reactivation",
  "no_show_recovery",
]);

// Automação (spec 12): estado do fluxo e tipos auxiliares. Um fluxo é rascunho
// até ser testado e ativado; pausado interrompe novas entradas; arquivado é
// aposentado. automationRunStatusEnum classifica o resultado de cada execução.
export const automationStatusEnum = pgEnum("automation_status", ["draft", "active", "paused", "archived"]);
// "running" = contato ainda em andamento no meio de uma sequência (spec 12.4).
export const automationRunStatusEnum = pgEnum("automation_run_status", ["success", "failed", "skipped", "running"]);
// Motivos de falha de uma execução, espelhando os mesmos códigos da caixa de
// entrada (spec 12.4): o mesmo problema mostra o mesmo texto e a mesma correção.
export const automationFailCodeEnum = pgEnum("automation_fail_code", [
  "opted_out",
  "window_closed",
  "invalid_number",
  "no_template",
  "plan_blocked",
  "other",
]);

// Lembretes (spec 12.3): presets sobre o motor de automação. Tipo do lembrete e
// canal de envio.
export const reminderTypeEnum = pgEnum("reminder_type", ["appointment", "return", "birthday"]);
export const reminderChannelEnum = pgEnum("reminder_channel", ["whatsapp", "sms", "email"]);

// Um passo de ação do fluxo (spec 12.2), guardado como jsonb. Em linguagem de
// clínica. risk/minPlan espelham as checagens de permissão/plano das ferramentas
// de IA — uma automação nunca pode fazer o que seu criador não faria à mão.
export type AutomationStep = {
  kind:
    | "message"
    | "task"
    | "notify"
    | "move_stage"
    | "tag"
    | "wait"
    | "payment_link"
    | "stop_sequence"
    | "branch";
  label: string;
  detail?: string;
  delayHours?: number;
  risk?: "safe" | "money";
  minPlan?: "essencial" | "profissional" | "premium";
};
// Resultado de um passo dentro de uma execução (spec 12.4), guardado como jsonb.
// result: o que aconteceu de fato com aquele passo; failCode casa com a caixa de
// entrada quando houve falha de envio; at = quando o passo rodou (ISO).
export type RunStep = {
  kind: AutomationStep["kind"];
  label: string;
  result: "sent" | "created" | "moved" | "tagged" | "skipped" | "held" | "failed" | "waiting";
  reason?: string;
  failCode?: "opted_out" | "window_closed" | "invalid_number" | "no_template" | "plan_blocked" | "other";
  at?: string;
};

// Uma condição ("somente se"), em leitura simples (spec 12.2). field/op/value
// guardam a condição estruturada (para edição); readout é a frase pronta.
export type AutomationCondition = { field?: string; op?: string; value?: string; readout: string };

// Instantâneo versionado de um fluxo (spec 12.2 — histórico e rollback). Guarda
// o que define o comportamento; contatos em andamento seguem a versão em que
// entraram, novas entradas usam a versão publicada atual.
export type AutomationSnapshot = {
  trigger: string;
  description: string;
  conditions: AutomationCondition[];
  actions: AutomationStep[];
  exitOn: string[];
  frequencyCapHours: number | null;
  quietHours: boolean;
  reEnroll: string;
};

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
    // Regras de agendamento da clínica (spec 14.8, janela de agendamento e buffer).
    // horizonDays: até quantos dias à frente se pode agendar.
    // minNoticeMinutes: antecedência mínima entre agora e o início da consulta.
    // bufferMinutes: intervalo obrigatório antes/depois de cada consulta.
    bookingHorizonDays: integer("booking_horizon_days").notNull().default(60),
    minNoticeMinutes: integer("min_notice_minutes").notNull().default(0),
    bufferMinutes: integer("buffer_minutes").notNull().default(0),
    // Perfil e identidade da clínica (spec 14.1). Branding, contato, endereço,
    // horário de funcionamento exibido ao público, fuso/idioma e páginas públicas.
    logoUrl: text("logo_url"),
    brandColor: text("brand_color"),
    addressText: text("address_text"),
    phone: text("phone"),
    email: text("email"),
    website: text("website"),
    timezone: text("timezone").notNull().default("America/Sao_Paulo"),
    language: text("language").notNull().default("pt-BR"),
    // Horário de funcionamento por dia da semana (0=domingo..6=sábado).
    businessHours: jsonb("business_hours").$type<BusinessHours>(),
    publicBooking: boolean("public_booking").notNull().default(false),
    publicPayment: boolean("public_payment").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("clinics_company_idx").on(t.companyId)],
);

// Horário de funcionamento de um dia (spec 14.1): fechado, ou abre/fecha com um
// intervalo opcional. Horas no formato "HH:MM".
export type DayHours = { closed: boolean; open: string; close: string; breakStart?: string; breakEnd?: string };
export type BusinessHours = Record<string, DayHours>;

// Salas de atendimento da clínica (spec 14.8). Uma consulta pode ocupar uma sala;
// duas consultas não podem usar a mesma sala ao mesmo tempo.
export const rooms = pgTable(
  "rooms",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("rooms_clinic_idx").on(t.clinicId)],
);

// Catálogo de serviços/procedimentos (spec 14.6): o que a clínica oferece, a
// duração, o preço (particular e convênio) e a regra de pré-pagamento. É o
// catálogo da empresa (vale para todas as clínicas dela).
export const services = pgTable(
  "services",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    category: text("category"),
    durationMin: integer("duration_min").notNull().default(30),
    priceCents: integer("price_cents").notNull().default(0),
    // Preço por convênio (nulo = usa o particular). O tipo de pagador do paciente
    // (patients.payerType) escolhe qual preço aplicar na cobrança.
    insurancePriceCents: integer("insurance_price_cents"),
    prepayRule: prepayRuleEnum("prepay_rule").notNull().default("none"),
    // Procedimento que exige consentimento documentado (spec 8.5): o registro
    // avisa se o termo não estiver anexado.
    requiresConsent: boolean("requires_consent").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("services_company_idx").on(t.companyId)],
);

// Estoque de materiais (fatia mínima do spec 14.11, necessária para 8.5). O
// gerenciamento completo (entradas, alertas, inventário) vem em 14.11.
export const stockItems = pgTable(
  "stock_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    unit: text("unit"),
    quantity: integer("quantity").notNull().default(0),
    // Estoque e materiais (spec 14.11): nível mínimo para o alerta de estoque baixo,
    // fornecedor e estado ativo/inativo.
    lowStockThreshold: integer("low_stock_threshold").notNull().default(0),
    supplier: text("supplier"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("stock_company_idx").on(t.companyId)],
);

// Movimentações de estoque (spec 14.11): entrada, saída e ajuste, cada uma com o
// saldo resultante e, quando ajuste, um motivo obrigatório.
export const stockMovementKindEnum = pgEnum("stock_movement_kind", ["in", "out", "adjustment"]);
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    stockItemId: uuid("stock_item_id")
      .notNull()
      .references(() => stockItems.id, { onDelete: "cascade" }),
    kind: stockMovementKindEnum("kind").notNull(),
    // Delta aplicado ao saldo (positivo entra, negativo sai; ajuste = diferença).
    delta: integer("delta").notNull(),
    resultingLevel: integer("resulting_level").notNull(),
    reason: text("reason"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("stock_mov_item_idx").on(t.stockItemId, t.createdAt), index("stock_mov_company_idx").on(t.companyId)],
);
export type StockItem = typeof stockItems.$inferSelect;
export type StockMovement = typeof stockMovements.$inferSelect;

// Procedimento realizado (spec 8.5). Liga-se ao catálogo, à consulta/atendimento
// e, opcionalmente, a uma cobrança; registra consentimento e instruções.
export const procedures = pgTable(
  "procedures",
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
    performedBy: uuid("performed_by").references(() => users.id, { onDelete: "set null" }),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    encounterId: uuid("encounter_id").references(() => encounters.id, { onDelete: "set null" }),
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    performedAt: timestamp("performed_at", { withTimezone: true }).defaultNow().notNull(),
    requiresConsent: boolean("requires_consent").notNull().default(false),
    consentAttached: boolean("consent_attached").notNull().default(false),
    consentNote: text("consent_note"),
    instructions: text("instructions"),
    chargeId: uuid("charge_id"),
    instructionsSentAt: timestamp("instructions_sent_at", { withTimezone: true }),
    instructionsSentResult: text("instructions_sent_result"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("proc_company_idx").on(t.companyId),
    index("proc_patient_idx").on(t.patientId),
  ],
);

// Materiais consumidos num procedimento (spec 8.5): decrementa o estoque e
// sinaliza divergência quando a quantidade excede o disponível.
export const procedureMaterials = pgTable(
  "procedure_materials",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    procedureId: uuid("procedure_id")
      .notNull()
      .references(() => procedures.id, { onDelete: "cascade" }),
    stockItemId: uuid("stock_item_id").references(() => stockItems.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    quantity: integer("quantity").notNull().default(1),
    shortfall: boolean("shortfall").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("procmat_proc_idx").on(t.procedureId)],
);

// Documento/anexo do prontuário (spec 8.6). O armazenamento real do arquivo
// entra com o módulo de arquivos; aqui guardamos a referência (nome/tipo/tamanho),
// a categoria, a origem, o versionamento e a exclusão com retenção (LGPD).
export const documents = pgTable(
  "documents",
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
    fileName: text("file_name").notNull(),
    kind: documentKindEnum("kind").notNull().default("other"),
    category: text("category").notNull(),
    // Categoria administrativa (identidade, convênio, termo) x clínica. Gate de
    // acesso: o balcão só mexe em administrativos.
    administrative: boolean("administrative").notNull().default(false),
    source: documentSourceEnum("source").notNull().default("uploaded"),
    sizeKb: integer("size_kb").notNull().default(0),
    note: text("note"),
    version: integer("version").notNull().default(1),
    // Versionamento: quando um documento é substituído, a versão antiga aponta
    // para a nova e sai da galeria corrente.
    supersededById: uuid("superseded_by_id"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    uploadedByName: text("uploaded_by_name"),
    // Exclusão com retenção (LGPD): esconde da galeria, mantém a trilha.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    deletedBy: uuid("deleted_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("doc_company_idx").on(t.companyId),
    index("doc_patient_idx").on(t.patientId),
  ],
);

// Tipos das estruturas no-code de um modelo clínico (spec 8.8).
export type TemplateSection = {
  label: string;
  type: "text" | "textarea" | "select";
  required: boolean;
  defaultText?: string;
  options?: string[];
};
export type TemplateVital = {
  label: string;
  unit?: string;
  min?: number | null;
  max?: number | null;
};

// Modelo clínico de atendimento/anamnese (spec 8.8): o cliente monta, sem
// programar, as seções, os sinais vitais (com unidade e faixa) e a que
// especialidade/tipo de consulta se aplica. Editar incrementa a versão; notas
// já escritas não mudam (as notas guardam o próprio texto, não o modelo).
export const clinicalTemplates = pgTable(
  "clinical_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").notNull().default("encounter"),
    specialty: text("specialty"),
    appointmentType: text("appointment_type"),
    sections: jsonb("sections").$type<TemplateSection[]>().notNull().default([]),
    vitals: jsonb("vitals").$type<TemplateVital[]>().notNull().default([]),
    active: boolean("active").notNull().default(true),
    isDefault: boolean("is_default").notNull().default(false),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("tpl_company_idx").on(t.companyId)],
);

// Favoritos clínicos (medicamentos e procedimentos) para acelerar o registro.
export const clinicalFavorites = pgTable(
  "clinical_favorites",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    kind: favoriteKindEnum("kind").notNull(),
    name: text("name").notNull(),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("fav_company_idx").on(t.companyId)],
);

// Assistência de IA ao atendimento (spec 8.9): um rascunho por atendimento. A
// IA só sugere; o médico revisa, edita e assina. Gravar/transcrever exige
// consentimento registrado; o conteúdo segue a LGPD (retenção/acesso/exclusão).
export const encounterAiDrafts = pgTable(
  "encounter_ai_drafts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    encounterId: uuid("encounter_id")
      .notNull()
      .references(() => encounters.id, { onDelete: "cascade" }),
    patientId: uuid("patient_id")
      .notNull()
      .references(() => patients.id, { onDelete: "cascade" }),
    consentCaptured: boolean("consent_captured").notNull().default(false),
    source: text("source").notNull().default("dictation"),
    transcript: text("transcript"),
    draftSubjective: text("draft_subjective"),
    draftObjective: text("draft_objective"),
    draftAssessment: text("draft_assessment"),
    draftPlan: text("draft_plan"),
    flagged: text("flagged"),
    status: aiDraftStatusEnum("status").notNull().default("empty"),
    aiAssisted: boolean("ai_assisted").notNull().default(false),
    model: text("model"),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("aidraft_encounter_idx").on(t.encounterId)],
);

// Encaminhamento e compartilhamento entre profissionais (spec 8.10).
// Interno: concede ao profissional-alvo acesso escopado e auditado ao registro
// deste paciente para o encaminhamento (não abre o prontuário inteiro a todos).
// Externo: gera um documento para imprimir/enviar, com consentimento e auditado,
// como uma receita. O estado (enviado/aceito/concluído/recusado/devolvido) é
// rastreado; recusar/devolver notifica quem encaminhou.
export const referrals = pgTable(
  "referrals",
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
    encounterId: uuid("encounter_id").references(() => encounters.id, { onDelete: "set null" }),
    type: referralTypeEnum("type").notNull(),
    // Quem encaminhou (o profissional de origem).
    fromDoctorId: uuid("from_doctor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Alvo interno: outro profissional da clínica. Nulo para encaminhamento externo.
    toDoctorId: uuid("to_doctor_id").references(() => users.id, { onDelete: "set null" }),
    // Alvo externo: nome do profissional/serviço de destino. Nulo para interno.
    toExternalName: text("to_external_name"),
    specialty: text("specialty"),
    reason: text("reason").notNull(),
    // Qual contexto clínico é compartilhado e sob qual escopo (declarado).
    sharedContext: text("shared_context"),
    scope: text("scope"),
    status: referralStatusEnum("status").notNull().default("sent"),
    declineReason: text("decline_reason"),
    // Externo: exige consentimento do paciente para compartilhar, como a receita.
    consentConfirmed: boolean("consent_confirmed").notNull().default(false),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    respondedBy: uuid("responded_by").references(() => users.id, { onDelete: "set null" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("referrals_patient_idx").on(t.patientId),
    index("referrals_to_doctor_idx").on(t.toDoctorId),
    index("referrals_from_doctor_idx").on(t.fromDoctorId),
  ],
);

// Quais profissionais realizam cada serviço (spec 14.6). Sem vínculo = qualquer
// profissional pode realizar.
export const serviceProfessionals = pgTable(
  "service_professionals",
  {
    serviceId: uuid("service_id")
      .notNull()
      .references(() => services.id, { onDelete: "cascade" }),
    doctorId: uuid("doctor_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [
    uniqueIndex("service_prof_unique").on(t.serviceId, t.doctorId),
    index("service_prof_service_idx").on(t.serviceId),
  ],
);

// Feriados da clínica (spec 14.8). Um feriado bloqueia o dia inteiro para
// agendamento; o motor de disponibilidade não oferece encaixes na data.
export const clinicHolidays = pgTable(
  "clinic_holidays",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    date: date("date").notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("holidays_clinic_idx").on(t.clinicId),
    uniqueIndex("holidays_clinic_date_unique").on(t.clinicId, t.date),
  ],
);

// Papel personalizado (perfil de permissões) criado pela própria empresa no
// construtor de papéis. Guarda a lista de capacidades concedidas como um array
// de texto; a resolução efetiva fica em src/lib/rbac.ts + src/lib/auth.ts.
export const roles = pgTable(
  "roles",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    capabilities: text("capabilities").array().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("roles_company_idx").on(t.companyId),
    uniqueIndex("roles_company_name_unique").on(t.companyId, t.name),
  ],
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
    // Papel personalizado opcional: quando preenchido, substitui a matriz padrão
    // de permissões do papel-base (exceto para "owner", sempre com acesso total).
    customRoleId: uuid("custom_role_id").references(() => roles.id, {
      onDelete: "set null",
    }),
    // Versão da sessão. É embutida no token no login; ao trocar/redefinir a
    // senha, incrementamos este número, o que invalida todos os tokens antigos
    // (revogação de sessão sem um armazenamento de sessões no servidor).
    tokenVersion: integer("token_version").notNull().default(0),
    active: boolean("active").notNull().default(true),
    // Identidade de agenda do profissional (spec 14.7). Só faz sentido para quem
    // atende (role "doctor"); nos demais fica vazio.
    specialty: text("specialty"),
    registration: text("registration"),
    agendaColor: text("agenda_color"),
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
    email: text("email"),
    // CPF (somente dígitos). Validado na action.
    document: text("document"),
    birthDate: date("birth_date"),
    sex: patientSexEnum("sex").notNull().default("unspecified"),
    notes: text("notes"),
    // Segurança clínica (spec 8.0): alergias conhecidas e sinalizadores de risco,
    // exibidos no cabeçalho fixo do prontuário e no subconjunto administrativo
    // que o balcão enxerga mesmo sem acesso clínico pleno.
    allergies: text("allergies"),
    riskFlags: text("risk_flags"),
    // Dados administrativos do contato 360.
    payerType: payerTypeEnum("payer_type").notNull().default("private"),
    insuranceName: text("insurance_name"),
    responsibleName: text("responsible_name"),
    responsiblePhone: text("responsible_phone"),
    consentStatus: consentStatusEnum("consent_status").notNull().default("unknown"),
    // Arquivamento: esconde das listas ativas mas preserva o histórico.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    stage: patientStageEnum("stage").notNull().default("lead"),
    // Posição manual do cartão dentro da etapa no funil (menor = mais no topo).
    sortOrder: integer("sort_order").notNull().default(0),
    source: text("source"),
    // Valores de campos personalizados (spec 14.4): mapa chave-do-campo → valor
    // guardado como texto. As definições vivem em customFields.
    customValues: jsonb("custom_values").$type<Record<string, string>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("patients_company_idx").on(t.companyId),
    index("patients_clinic_idx").on(t.clinicId),
    index("patients_stage_order_idx").on(t.stage, t.sortOrder),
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
    roomId: uuid("room_id").references(() => rooms.id, { onDelete: "set null" }),
    serviceId: uuid("service_id").references(() => services.id, { onDelete: "set null" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    status: apptStatusEnum("status").notNull().default("scheduled"),
    reason: text("reason"),
    // Detalhe da consulta (spec 7.2): motivo do cancelamento, chegada/check-in e
    // uma nota administrativa editável.
    canceledReason: text("canceled_reason"),
    checkInAt: timestamp("check_in_at", { withTimezone: true }),
    adminNote: text("admin_note"),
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
    // Consulta à qual este atendimento está ligado (spec 8.2 "link to appointment").
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    status: encounterStatusEnum("status").notNull().default("draft"),
    happenedAt: timestamp("happened_at", { withTimezone: true }).defaultNow().notNull(),
    complaint: text("complaint"),
    // Seções estruturadas SOAP (spec 8.2). `notes` segue como texto livre e
    // mantém compatibilidade com o registro rápido do contato 360.
    subjective: text("subjective"),
    objective: text("objective"),
    assessment: text("assessment"),
    plan: text("plan"),
    notes: text("notes"),
    diagnosis: text("diagnosis"),
    // Sinais vitais do template (peso, altura, PA, FC, etc.) como mapa chave→valor;
    // as faixas de normalidade e o destaque de fora-da-faixa vivem em lib/vitals.
    vitals: jsonb("vitals").$type<Record<string, string>>(),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    signedBy: uuid("signed_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("enc_company_idx").on(t.companyId),
    index("enc_patient_idx").on(t.patientId),
  ],
);

// Diagnósticos codificados (CID-10) de um atendimento (spec 8.2 "coding").
export const encounterDiagnoses = pgTable(
  "encounter_diagnoses",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    encounterId: uuid("encounter_id")
      .notNull()
      .references(() => encounters.id, { onDelete: "cascade" }),
    code: text("code").notNull(),
    label: text("label").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("encdx_encounter_idx").on(t.encounterId)],
);

// Adendos/correções datados a um atendimento já assinado (spec 8.2). O registro
// original permanece; o adendo é apenas acrescentado (append-only) e auditado.
export const encounterAddenda = pgTable(
  "encounter_addenda",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    encounterId: uuid("encounter_id")
      .notNull()
      .references(() => encounters.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    text: text("text").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("encadd_encounter_idx").on(t.encounterId)],
);

// Receita (spec 8.3). Pode estar ligada a um atendimento. A assinatura legal é
// feita pelo provedor externo (Memed/ICP-Brasil); aqui guardamos o estado, a
// referência do provedor e o resultado do envio ao paciente.
export const prescriptions = pgTable(
  "prescriptions",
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
    encounterId: uuid("encounter_id").references(() => encounters.id, { onDelete: "set null" }),
    status: prescriptionStatusEnum("status").notNull().default("draft"),
    // Receita de medicamento controlado: regras extras e restrição de envio.
    controlled: boolean("controlled").notNull().default(false),
    notes: text("notes"),
    // Assinatura (provedor externo).
    signatureProvider: text("signature_provider"),
    signatureRef: text("signature_ref"),
    signatureError: text("signature_error"),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    signedBy: uuid("signed_by").references(() => users.id, { onDelete: "set null" }),
    // Motivo registrado quando o prescritor ignora um alerta de alergia/interação.
    overrideReason: text("override_reason"),
    // Envio ao paciente.
    sentAt: timestamp("sent_at", { withTimezone: true }),
    sentChannel: text("sent_channel"),
    sentResult: text("sent_result"),
    // Reemissão/substituição: aponta para a receita de origem (o original é mantido).
    replacesId: uuid("replaces_id"),
    canceledAt: timestamp("canceled_at", { withTimezone: true }),
    canceledReason: text("canceled_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("rx_company_idx").on(t.companyId),
    index("rx_patient_idx").on(t.patientId),
  ],
);

// Itens de uma receita (spec 8.3): posologia estruturada.
export const prescriptionItems = pgTable(
  "prescription_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    prescriptionId: uuid("prescription_id")
      .notNull()
      .references(() => prescriptions.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    dose: text("dose"),
    route: text("route"),
    frequency: text("frequency"),
    duration: text("duration"),
    quantity: text("quantity"),
    instructions: text("instructions"),
    controlled: boolean("controlled").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("rxitem_rx_idx").on(t.prescriptionId)],
);

// Modelos de receita reutilizáveis (spec 8.3). Os itens ficam como um array
// (chave→valor) para aplicar rapidamente em uma nova receita.
export const prescriptionTemplates = pgTable(
  "prescription_templates",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    items: jsonb("items").$type<Record<string, string>[]>().notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("rxtpl_company_idx").on(t.companyId)],
);

// Pedido de exame (spec 8.4). Pode ser um exame ou um painel; liga-se ao
// atendimento de origem. O resultado (arquivo/valores) fica em examResults.
export const examRequests = pgTable(
  "exam_requests",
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
    encounterId: uuid("encounter_id").references(() => encounters.id, { onDelete: "set null" }),
    status: examStatusEnum("status").notNull().default("requested"),
    priority: examPriorityEnum("priority").notNull().default("routine"),
    indication: text("indication"),
    // Interpretação clínica do resultado (só o médico marca).
    abnormal: boolean("abnormal").notNull().default(false),
    critical: boolean("critical").notNull().default(false),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    // Envio do pedido ao laboratório e do resultado ao paciente.
    sentToLabAt: timestamp("sent_to_lab_at", { withTimezone: true }),
    sentToPatientAt: timestamp("sent_to_patient_at", { withTimezone: true }),
    sendResult: text("send_result"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("exam_company_idx").on(t.companyId),
    index("exam_patient_idx").on(t.patientId),
  ],
);

// Itens pedidos (exame único ou painel).
export const examItems = pgTable(
  "exam_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    requestId: uuid("request_id")
      .notNull()
      .references(() => examRequests.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("examitem_req_idx").on(t.requestId)],
);

// Resultados anexados a um pedido (arquivo PDF/imagem e/ou valores estruturados).
// O armazenamento real de arquivos (S3/local) entra na fase de exames; aqui
// guardamos o nome do arquivo e um campo de valores/observações.
export const examResults = pgTable(
  "exam_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    requestId: uuid("request_id")
      .notNull()
      .references(() => examRequests.id, { onDelete: "cascade" }),
    fileName: text("file_name"),
    fileKind: text("file_kind"),
    value: text("value"),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    uploadedByName: text("uploaded_by_name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("examres_req_idx").on(t.requestId)],
);

// Lista de problemas/condições do paciente (spec 8.1). Ativos x resolvidos,
// com código CID-10 opcional. Append-only na prática: resolver preenche
// resolvedAt em vez de apagar.
export const problems = pgTable(
  "problems",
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
    // CID-10 opcional (ex.: "M54.5") e rótulo clínico obrigatório.
    code: text("code"),
    label: text("label").notNull(),
    status: problemStatusEnum("status").notNull().default("active"),
    note: text("note"),
    onsetDate: date("onset_date"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("problems_company_idx").on(t.companyId),
    index("problems_patient_idx").on(t.patientId),
  ],
);

// Medicações do paciente (spec 8.1 "reconcile medications"). Em uso x suspensas.
export const medications = pgTable(
  "medications",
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
    name: text("name").notNull(),
    dose: text("dose"),
    frequency: text("frequency"),
    status: medicationStatusEnum("status").notNull().default("current"),
    note: text("note"),
    startedOn: date("started_on"),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("medications_company_idx").on(t.companyId),
    index("medications_patient_idx").on(t.patientId),
  ],
);

// Regras de disponibilidade por profissional: janelas semanais de atendimento.
// weekday 0=domingo ... 6=sábado; minutos desde a meia-noite (local da clínica).
export const availabilityRules = pgTable(
  "availability_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id").notNull().references(() => clinics.id, { onDelete: "cascade" }),
    doctorId: uuid("doctor_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    weekday: integer("weekday").notNull(),
    startMinute: integer("start_minute").notNull(),
    endMinute: integer("end_minute").notNull(),
    slotMinutes: integer("slot_minutes").notNull().default(30),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("avail_doctor_weekday_idx").on(t.doctorId, t.weekday)],
);

// Bloqueios/folgas pontuais de um profissional (férias, almoço, compromisso).
export const timeBlocks = pgTable(
  "time_blocks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id").notNull().references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id").notNull().references(() => clinics.id, { onDelete: "cascade" }),
    doctorId: uuid("doctor_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("block_doctor_idx").on(t.doctorId, t.startsAt)],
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
    // Cobrança vinculada a uma consulta (spec 7.2 / Fase 4 Asaas). Nulo = avulsa.
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    description: text("description").notNull(),
    amountCents: integer("amount_cents").notNull(),
    method: paymentMethodEnum("method").notNull().default("pix"),
    status: paymentStatusEnum("status").notNull().default("pending"),
    dueDate: date("due_date"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    // Marcos do ciclo da cobrança (spec 9.1/9.4). O envio real e o webhook são da
    // Fase 4 (Asaas); aqui os marcos de envio/estorno/cancelamento são manuais.
    sentAt: timestamp("sent_at", { withTimezone: true }),
    refundedAt: timestamp("refunded_at", { withTimezone: true }),
    canceledAt: timestamp("canceled_at", { withTimezone: true }),
    statusReason: text("status_reason"),
    // Estados ricos do ciclo (spec 9.4). Pagamento parcial e estorno parcial
    // guardam quanto já entrou/saiu; o saldo é derivado de amountCents.
    amountPaidCents: integer("amount_paid_cents").notNull().default(0),
    amountRefundedCents: integer("amount_refunded_cents").notNull().default(0),
    // Envio do link: canal e resultado de entrega (spec 9.4 "Link sent").
    sentChannel: text("sent_channel"),
    sentResult: text("sent_result"),
    viewedAt: timestamp("viewed_at", { withTimezone: true }),
    expiredAt: timestamp("expired_at", { withTimezone: true }),
    disputedAt: timestamp("disputed_at", { withTimezone: true }),
    // Motivo específico de uma falha (cartão recusado: "insufficient_funds" etc).
    failureReason: text("failure_reason"),
    // Lançamento manual de recebível (spec 9.2): não vem do provedor, marcado
    // como manual para ser distinguível nos relatórios/conciliação.
    isManual: boolean("is_manual").notNull().default(false),
    // Conciliação (spec 9.2): a qual lote de repasse do provedor este pagamento
    // foi conciliado. Nulo = recebido no app mas ainda não conciliado.
    settlementId: uuid("settlement_id").references((): AnyPgColumn => settlements.id, { onDelete: "set null" }),
  },
  (t) => [
    index("pay_company_idx").on(t.companyId),
    index("pay_clinic_idx").on(t.clinicId),
  ],
);

// Contas a pagar (spec 9.2): as despesas/contas da própria clínica, com
// categoria, fornecedor, vencimento, estado e recorrência. A recorrência gera a
// próxima instância sob demanda (nunca infinitas de uma vez).
export const payables = pgTable(
  "payables",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    supplier: text("supplier"),
    description: text("description").notNull(),
    amountCents: integer("amount_cents").notNull(),
    dueDate: date("due_date"),
    status: payableStatusEnum("status").notNull().default("open"),
    recurrence: payableRecurrenceEnum("recurrence").notNull().default("none"),
    // Próxima data a gerar quando recorrente (avança a cada geração).
    nextRunDate: date("next_run_date"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    statusReason: text("status_reason"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("payables_clinic_idx").on(t.clinicId)],
);

// Lote de repasse do provedor (Asaas), para conciliação (spec 9.2). O valor
// repassado é a verdade do provedor; o app concilia seus pagamentos contra ele
// e sinaliza a diferença entre "confirmado no app" e "repassado".
export const settlements = pgTable(
  "settlements",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    provider: text("provider").notNull().default("asaas"),
    reference: text("reference").notNull(),
    amountCents: integer("amount_cents").notNull(),
    settledAt: date("settled_at").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("settlements_clinic_idx").on(t.clinicId)],
);

// Assinatura da clínica no Ophex (spec 9.3). Uma por empresa. Billing real via
// Stripe é da Fase 4; aqui o estado/limites/faturas são simulados e auditados.
// Distinto de tudo que é voltado ao paciente (Asaas).
export const subscriptions = pgTable(
  "subscriptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    plan: subscriptionPlanEnum("plan").notNull().default("profissional"),
    status: subscriptionStatusEnum("status").notNull().default("trialing"),
    priceCents: integer("price_cents").notNull().default(0),
    trialEndsAt: timestamp("trial_ends_at", { withTimezone: true }),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    canceledAt: timestamp("canceled_at", { withTimezone: true }),
    pastDueSince: timestamp("past_due_since", { withTimezone: true }),
    // Meio de pagamento em arquivo (marca + 4 últimos dígitos; token real no Stripe).
    paymentBrand: text("payment_brand"),
    paymentLast4: text("payment_last4"),
    // Uso e custo de IA (spec 11.7): a partir de que % do limite de IA do plano o
    // painel de custo passa a avisar que o consumo está se aproximando do teto.
    aiAlertThreshold: integer("ai_alert_threshold").notNull().default(80),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("subscriptions_company_unique").on(t.companyId)],
);

// Faturas da assinatura (histórico + download), spec 9.3.
export const invoices = pgTable(
  "invoices",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    subscriptionId: uuid("subscription_id").references(() => subscriptions.id, { onDelete: "cascade" }),
    reference: text("reference").notNull(),
    amountCents: integer("amount_cents").notNull(),
    status: invoiceStatusEnum("status").notNull().default("open"),
    periodStart: date("period_start"),
    periodEnd: date("period_end"),
    issuedAt: timestamp("issued_at", { withTimezone: true }).defaultNow().notNull(),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("invoices_company_idx").on(t.companyId)],
);

// Linha do tempo auditada de uma cobrança (spec 9.1/9.4): cada mudança de estado
// grava um evento imutável com quem/o-quê/quando, valor e motivo. A lista deriva
// o "último evento" daqui; o detalhe mostra a trilha completa.
export const paymentEvents = pgTable(
  "payment_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "cascade" }),
    type: paymentEventEnum("type").notNull(),
    label: text("label").notNull(),
    detail: text("detail"),
    amountCents: integer("amount_cents"),
    channel: text("channel"),
    result: text("result"),
    // Quem disparou (nulo = gatilho do provedor/sistema, ex.: webhook).
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("pay_event_payment_idx").on(t.paymentId)],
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
    // active é mantido em sincronia com status (status==='active') por
    // compatibilidade com o toggle antigo; status é a fonte da verdade (spec 12).
    active: boolean("active").notNull().default(true),
    // --- spec 12: modelo rico ---
    status: automationStatusEnum("status").notNull().default("active"),
    description: text("description").notNull().default(""),
    // Condições ("somente se") e passos de ação ("então"), em jsonb.
    conditions: jsonb("conditions").$type<AutomationCondition[]>().notNull().default([]),
    actions: jsonb("actions").$type<AutomationStep[]>().notNull().default([]),
    // Condições de saída (chaves): quando o contato deixa o fluxo.
    exitOn: jsonb("exit_on").$type<string[]>().notNull().default([]),
    // Controles anti-spam / cadência.
    frequencyCapHours: integer("frequency_cap_hours"),
    quietHours: boolean("quiet_hours").notNull().default(true),
    reEnroll: text("re_enroll").notNull().default("ignore"), // ignore | restart | queue
    // Observabilidade (lista 12.1 + histórico 12.4).
    enrolledCount: integer("enrolled_count").notNull().default(0),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    // Versionamento (spec 12.2): publishedVersion = versão em produção (0 = nunca
    // ativada); hasUnpublishedChanges = há rascunho não ativado.
    version: integer("version").notNull().default(0),
    publishedVersion: integer("published_version").notNull().default(0),
    hasUnpublishedChanges: boolean("has_unpublished_changes").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("auto_company_idx").on(t.companyId), index("auto_status_idx").on(t.status)],
);

// Versões publicadas de uma automação (spec 12.2), para histórico e rollback.
export const automationVersions = pgTable(
  "automation_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    snapshot: jsonb("snapshot").$type<AutomationSnapshot>().notNull(),
    note: text("note"),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "set null" }),
    publishedByName: text("published_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("auto_versions_idx").on(t.automationId, t.version)],
);

// Regras de lembrete (spec 12.3): presets por tipo (consulta/retorno/aniversário),
// com um ou vários horários (offsetsHours, ex.: 24h e 2h antes), canal, modelo de
// mensagem e escopo de serviços (vazio = todos). isDefault marca a regra padrão do
// tipo; regras com serviceScope preenchido são overrides por serviço. clinicId
// nulo = padrão da empresa. oneTapConfirm liga o confirmar/cancelar com um toque.
export const reminderRules = pgTable(
  "reminder_rules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id").references(() => clinics.id, { onDelete: "set null" }),
    type: reminderTypeEnum("type").notNull(),
    isDefault: boolean("is_default").notNull().default(true),
    enabled: boolean("enabled").notNull().default(true),
    offsetsHours: jsonb("offsets_hours").$type<number[]>().notNull().default([]),
    channel: reminderChannelEnum("channel").notNull().default("whatsapp"),
    template: text("template").notNull().default(""),
    serviceScope: jsonb("service_scope").$type<string[]>().notNull().default([]),
    oneTapConfirm: boolean("one_tap_confirm").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("reminder_rules_company_type_idx").on(t.companyId, t.type)],
);

// Histórico de execução de automações (spec 12.4): cada execução por contato,
// com o resultado (sucesso/falha/pulado) e o motivo. Alimenta o indicador de
// saúde da lista (12.1) e o log detalhado (12.4).
export const automationRuns = pgTable(
  "automation_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    automationId: uuid("automation_id")
      .notNull()
      .references(() => automations.id, { onDelete: "cascade" }),
    contactLabel: text("contact_label").notNull(),
    // Contato ligado à execução (opcional): permite abrir a ficha e tirar da
    // sequência. Sem FK forte — o rótulo basta para o log mesmo se o contato sair.
    contactId: uuid("contact_id"),
    // Gatilho que disparou esta execução (12.4). Nulo em execuções antigas.
    trigger: automationTriggerEnum("trigger"),
    status: automationRunStatusEnum("status").notNull(),
    summary: text("summary").notNull().default(""),
    reason: text("reason"),
    // Código da falha (casa com a caixa de entrada) para filtro e detecção de surto.
    failCode: automationFailCodeEnum("fail_code"),
    // Passo a passo do que aconteceu nesta execução (12.4).
    steps: jsonb("steps").$type<RunStep[]>().notNull().default([]),
    // Posição atual do contato na sequência, em leitura simples (ex.: "Passo 2 de
    // 4 — aguardando 1 dia"). Preenchido enquanto status = running.
    position: text("position"),
    // Duração da execução em ms (nulo enquanto em andamento).
    durationMs: integer("duration_ms"),
    // Tentativas já feitas de reprocessar um passo falho, e se escalou para humano.
    retryCount: integer("retry_count").notNull().default(0),
    escalated: boolean("escalated").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("auto_runs_automation_idx").on(t.automationId, t.createdAt),
    index("auto_runs_company_idx").on(t.companyId, t.createdAt),
  ],
);

// Preferências de relatórios por usuário (spec 13.1): relatórios fixados,
// vistos recentemente, período e clínica padrão que a home carrega para dentro
// de cada relatório aberto. Uma linha por usuário.
export const reportPreferences = pgTable(
  "report_preferences",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .unique()
      .references(() => users.id, { onDelete: "cascade" }),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    // Chaves de relatório (do registro em src/lib/reports.ts).
    pinned: jsonb("pinned").$type<string[]>().notNull().default([]),
    recent: jsonb("recent").$type<string[]>().notNull().default([]),
    defaultRange: text("default_range").notNull().default("30d"),
    defaultClinicId: uuid("default_clinic_id").references(() => clinics.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("report_prefs_user_idx").on(t.userId)],
);
export type ReportPreferences = typeof reportPreferences.$inferSelect;

// Visibilidade de um relatório salvo (spec 13.8): privado (só o autor) ou da
// empresa (qualquer papel com permissão enxerga, mas sempre a própria fatia).
export const reportVisibilityEnum = pgEnum("report_visibility", ["private", "company"]);

// Configuração de um relatório montado no construtor (spec 13.8). Guardada como
// metadados (assunto + métrica + agrupamento + filtro + visualização); a consulta
// é sempre executada no escopo de quem abre, nunca com a visão mais ampla do autor.
export type SavedReportConfig = {
  subject: string;
  metric: string; // "count" | "sum:<field>"
  groupBy: string | null;
  range: string;
  viz: "table" | "bar";
  filterField?: string | null;
  filterValue?: string | null;
};

export const savedReports = pgTable(
  "saved_reports",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    subject: text("subject").notNull(),
    config: jsonb("config").$type<SavedReportConfig>().notNull(),
    visibility: reportVisibilityEnum("visibility").notNull().default("private"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("saved_reports_company_idx").on(t.companyId), index("saved_reports_owner_idx").on(t.ownerId)],
);
export type SavedReport = typeof savedReports.$inferSelect;

// §13.9 Entrega agendada de relatórios. frequência de envio, formato e status da
// última entrega.
export const scheduleFrequencyEnum = pgEnum("schedule_frequency", ["daily", "weekly", "monthly"]);
// Formato/canal da entrega: no app (cada pessoa vê a própria fatia ao abrir) ou
// e-mail com CSV anexo (envio real depende do canal de e-mail conectado).
export const scheduleFormatEnum = pgEnum("schedule_format", ["in_app", "email_csv"]);
export const scheduleRunStatusEnum = pgEnum("schedule_run_status", ["pending", "sent", "failed"]);

// Destinatário de um agendamento: um usuário validado da empresa, ou um e-mail
// externo explicitamente aprovado (13.9).
export type ScheduleRecipient = { type: "user" | "email"; value: string; label?: string };

export const reportSchedules = pgTable(
  "report_schedules",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Qual relatório: um do catálogo ("builtin" + chave) ou um salvo ("saved" + id).
    reportKind: text("report_kind").notNull(), // "builtin" | "saved"
    reportRef: text("report_ref").notNull(),
    label: text("label").notNull(),
    frequency: scheduleFrequencyEnum("frequency").notNull().default("weekly"),
    format: scheduleFormatEnum("format").notNull().default("in_app"),
    recipients: jsonb("recipients").$type<ScheduleRecipient[]>().notNull().default([]),
    enabled: boolean("enabled").notNull().default(true),
    // Dados sensíveis por e-mail externo exigem aprovação explícita do dono/admin,
    // registrada e auditada (13.9).
    requiresApproval: boolean("requires_approval").notNull().default(false),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedByName: text("approved_by_name"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    lastStatus: scheduleRunStatusEnum("last_status").notNull().default("pending"),
    lastError: text("last_error"),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("report_schedules_company_idx").on(t.companyId), index("report_schedules_creator_idx").on(t.createdBy)],
);
export type ReportSchedule = typeof reportSchedules.$inferSelect;

// §14.4 Campos personalizados. Tipo do campo, em linguagem da clínica.
export const customFieldTypeEnum = pgEnum("custom_field_type", ["text", "number", "date", "select", "currency", "phone"]);

export const customFields = pgTable(
  "custom_fields",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    // A que entidade se aplica (por ora, o contato/paciente).
    entity: text("entity").notNull().default("contact"),
    // Chave estável (slug) usada na jsonb de valores; o rótulo é o que a equipe vê.
    key: text("key").notNull(),
    label: text("label").notNull(),
    type: customFieldTypeEnum("type").notNull().default("text"),
    required: boolean("required").notNull().default(false),
    defaultValue: text("default_value"),
    // Opções de um campo "lista" (select).
    options: jsonb("options").$type<string[]>().notNull().default([]),
    helpText: text("help_text"),
    showOnCard: boolean("show_on_card").notNull().default(false),
    showOn360: boolean("show_on_360").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    // Remoção é suave (spec 14.4): esconde o campo sem destruir os valores guardados.
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("custom_fields_company_idx").on(t.companyId), uniqueIndex("custom_fields_key_unique").on(t.companyId, t.entity, t.key)],
);
export type CustomField = typeof customFields.$inferSelect;

// Trilha de auditoria: mudanças de papéis/permissões e tentativas de acesso
// negadas. Os campos de ator/alvo guardam um instantâneo em texto (nome, rótulo)
// para o registro sobreviver mesmo se o usuário ou o papel for removido depois.
export const auditLogs = pgTable(
  "audit_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type"),
    // Id do alvo (opcional): permite consultar a trilha de um registro específico
    // (ex.: "quem acessou este prontuário"), sem depender do nome do alvo.
    targetId: uuid("target_id"),
    targetLabel: text("target_label"),
    detail: text("detail").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("audit_company_created_idx").on(t.companyId, t.createdAt),
    index("audit_target_idx").on(t.targetId, t.createdAt),
  ],
);

// Eventos manuais da linha do tempo do contato: anotações, mudanças de etapa,
// conversão de ciclo de vida e (futuramente) ações de automação. É um registro
// append-only para os acontecimentos que não têm tabela própria; consultas,
// cobranças, mensagens e atendimentos já vêm das suas respectivas tabelas.
export const contactEvents = pgTable(
  "contact_events",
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
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    actorName: text("actor_name").notNull(),
    // "note" | "stage_change" | "lifecycle" | "automation"
    kind: text("kind").notNull(),
    detail: text("detail").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("cev_patient_created_idx").on(t.patientId, t.createdAt),
    index("cev_company_idx").on(t.companyId),
  ],
);

// Tarefas e atividades (spec 10): a rede de segurança do trabalho humano.
// Toda tarefa pertence a uma empresa + clínica (escopo), tem um responsável e
// está (quase sempre) ligada a um registro real — paciente, consulta, cobrança
// ou conversa — para que o trabalho nunca fique solto. Nada vence em silêncio:
// dueAt + status alimentam a escalação de atrasados.
export const tasks = pgTable(
  "tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    // Escopo: a clínica dona da tarefa (listas/visões respeitam o escopo do usuário).
    clinicId: uuid("clinic_id")
      .notNull()
      .references(() => clinics.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    status: taskStatusEnum("status").notNull().default("todo"),
    priority: taskPriorityEnum("priority").notNull().default("normal"),
    type: taskTypeEnum("type").notNull().default("internal"),
    dueAt: timestamp("due_at", { withTimezone: true }),
    // Responsável atual (nulo = não atribuída; aparece como "sem responsável").
    assigneeId: uuid("assignee_id").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    // Origem: pessoa, automação, evento clínico ou sistema. sourceLabel descreve
    // a origem para o rótulo "criada por ..." no cartão.
    source: taskSourceEnum("source").notNull().default("user"),
    sourceLabel: text("source_label"),
    recurrence: taskRecurrenceEnum("recurrence").notNull().default("none"),
    // Ligações opcionais ao registro de contexto (nunca mais de um faz sentido,
    // mas guardamos cada um para abrir o registro certo a partir da tarefa).
    linkContactId: uuid("link_contact_id").references(() => patients.id, { onDelete: "set null" }),
    linkAppointmentId: uuid("link_appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    linkPaymentId: uuid("link_payment_id").references(() => payments.id, { onDelete: "set null" }),
    linkConversationId: uuid("link_conversation_id").references(() => waConversations.id, { onDelete: "set null" }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by").references(() => users.id, { onDelete: "set null" }),
    // Soneca: oculta a tarefa das visões "para hoje" até a data, sem reabrir prazo.
    snoozedUntil: timestamp("snoozed_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("tasks_company_idx").on(t.companyId),
    index("tasks_assignee_status_idx").on(t.assigneeId, t.status),
    index("tasks_due_idx").on(t.dueAt),
  ],
);

// Checklist de uma tarefa (subitens marcáveis, ordenados).
export const taskChecklist = pgTable(
  "task_checklist",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    done: boolean("done").notNull().default(false),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("task_checklist_task_idx").on(t.taskId)],
);

// Comentários da tarefa (discussão com @menções que viram observadores).
export const taskComments = pgTable(
  "task_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    authorId: uuid("author_id").references(() => users.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("task_comments_task_idx").on(t.taskId)],
);

// Observadores: recebem a tarefa no radar sem serem o responsável (@menção).
export const taskWatchers = pgTable(
  "task_watchers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("task_watchers_unique").on(t.taskId, t.userId)],
);

// Linha do tempo da tarefa (criação, mudanças de estado, reatribuição, prazo,
// comentários), para a trilha de atividade no detalhe.
export const taskActivity = pgTable(
  "task_activity",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    actorName: text("actor_name").notNull(),
    action: text("action").notNull(),
    detail: text("detail"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("task_activity_task_idx").on(t.taskId)],
);

// Uma situação (flow) do agente: comportamento por caso (novo paciente,
// agendamento, pagamento, etc.) com instruções próprias.
export type AgentFlow = { key: string; enabled: boolean; instructions: string };

export const aiAgents = pgTable(
  "ai_agents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    // Nulo = agente de toda a empresa; senão restrito a uma clínica.
    clinicId: uuid("clinic_id").references(() => clinics.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    role: aiAgentRoleEnum("role").notNull().default("reception"),
    status: aiAgentStatusEnum("status").notNull().default("draft"),
    // Identidade e tom (presets simples + texto livre), em linguagem de clínica.
    tone: text("tone").notNull().default("Cordial e objetivo"),
    // Instruções e objetivos (sem "prompt": linguagem simples).
    instructions: text("instructions").notNull().default(""),
    salesBehavior: text("sales_behavior").notNull().default(""),
    // Restrições/guardrails e o aviso obrigatório (disclaimer).
    guardrails: text("guardrails").notNull().default(""),
    disclaimer: text("disclaimer").notNull().default(""),
    // Handoff: quando e para quem passar a um humano; comportamento fora do horário.
    handoffWhen: text("handoff_when").notNull().default(""),
    handoffTarget: text("handoff_target").notNull().default("Fila de atendimento"),
    afterHours: text("after_hours").notNull().default(""),
    // Custo em linguagem simples: economia / equilíbrio / melhor qualidade.
    modelTier: aiModelTierEnum("model_tier").notNull().default("balanced"),
    perConversationLimit: integer("per_conversation_limit").notNull().default(20),
    // Conhecimento (nesta fatia, uma nota simples; o gerenciador completo é 11.3).
    knowledgeNote: text("knowledge_note").notNull().default(""),
    // Conjuntos configuráveis.
    channels: jsonb("channels").$type<string[]>().notNull().default([]),
    tools: jsonb("tools").$type<string[]>().notNull().default([]),
    flows: jsonb("flows").$type<AgentFlow[]>().notNull().default([]),
    // Versão publicada atualmente em produção (0 = nunca publicado).
    publishedVersion: integer("published_version").notNull().default(0),
    // Há mudanças no rascunho ainda não publicadas?
    hasUnpublishedChanges: boolean("has_unpublished_changes").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    lastEditedBy: uuid("last_edited_by").references(() => users.id, { onDelete: "set null" }),
    lastEditedByName: text("last_edited_by_name"),
    lastEditedAt: timestamp("last_edited_at", { withTimezone: true }).defaultNow().notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ai_agents_company_idx").on(t.companyId)],
);

// Histórico de versões publicadas (snapshot completo) para rollback auditável.
export const aiAgentVersions = pgTable(
  "ai_agent_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => aiAgents.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    // Config completa do agente no momento da publicação.
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
    note: text("note"),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "set null" }),
    publishedByName: text("published_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ai_agent_versions_agent_idx").on(t.agentId, t.version)],
);

// Coleção de conhecimento (ex.: "Serviços e preços", "Informações da clínica").
export const knowledgeCollections = pgTable(
  "knowledge_collections",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id").references(() => clinics.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    // tenant = toda a empresa pode usar; agents = só os agentes atribuídos.
    scope: kbScopeEnum("scope").notNull().default("agents"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("kb_collections_company_idx").on(t.companyId)],
);

// Fonte de conhecimento dentro de uma coleção (arquivo, texto, FAQ, link).
export const knowledgeSources = pgTable(
  "knowledge_sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => knowledgeCollections.id, { onDelete: "cascade" }),
    type: kbSourceTypeEnum("type").notNull(),
    title: text("title").notNull(),
    // Conteúdo pesquisável (texto puro; para arquivo = texto extraído na Fase 4).
    content: text("content").notNull().default(""),
    // FAQ guarda pergunta + resposta separadas (content = pergunta + resposta).
    question: text("question"),
    answer: text("answer"),
    sourceUrl: text("source_url"), // para type=link
    fileName: text("file_name"), // para type=file
    sizeBytes: integer("size_bytes").notNull().default(0),
    status: kbSourceStatusEnum("status").notNull().default("processing"),
    failReason: text("fail_reason"),
    // Dado sensível detectado (LGPD): precisa de confirmação antes de indexar.
    sensitiveFlagged: boolean("sensitive_flagged").notNull().default(false),
    sensitiveConfirmed: boolean("sensitive_confirmed").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    version: integer("version").notNull().default(1),
    lastIndexedAt: timestamp("last_indexed_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("kb_sources_collection_idx").on(t.collectionId)],
);

// Atribuição de uma coleção (scope=agents) a agentes específicos.
export const knowledgeCollectionAgents = pgTable(
  "knowledge_collection_agents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    collectionId: uuid("collection_id")
      .notNull()
      .references(() => knowledgeCollections.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => aiAgents.id, { onDelete: "cascade" }),
  },
  (t) => [uniqueIndex("kb_collection_agent_unique").on(t.collectionId, t.agentId)],
);

// Uma opção de um nó de menu: rótulo + nó de destino.
export type ChatbotOption = { label: string; targetNodeId: string | null };

export const chatbotFlows = pgTable(
  "chatbot_flows",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id").references(() => clinics.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    status: aiAgentStatusEnum("status").notNull().default("draft"),
    channels: jsonb("channels").$type<string[]>().notNull().default([]),
    // Nó inicial do fluxo (primeira mensagem ao paciente).
    startNodeId: uuid("start_node_id"),
    // O que fazer quando o paciente digita algo fora do menu: passar para a IA
    // (se houver) ou para um humano. Nunca silêncio.
    fallback: text("fallback").notNull().default("human"),
    publishedVersion: integer("published_version").notNull().default(0),
    hasUnpublishedChanges: boolean("has_unpublished_changes").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    lastEditedBy: uuid("last_edited_by").references(() => users.id, { onDelete: "set null" }),
    lastEditedByName: text("last_edited_by_name"),
    lastEditedAt: timestamp("last_edited_at", { withTimezone: true }).defaultNow().notNull(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("chatbot_flows_company_idx").on(t.companyId)],
);

export const chatbotNodes = pgTable(
  "chatbot_nodes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    flowId: uuid("flow_id")
      .notNull()
      .references(() => chatbotFlows.id, { onDelete: "cascade" }),
    kind: chatbotNodeKindEnum("kind").notNull().default("message"),
    title: text("title").notNull(),
    message: text("message").notNull().default(""),
    // Para kind=action: a ação de backend (reaproveita o catálogo de tools).
    action: text("action"),
    // Para kind=message: as opções do menu (ramificações).
    options: jsonb("options").$type<ChatbotOption[]>().notNull().default([]),
    // Próximo nó após uma ação (ou após uma mensagem sem opções).
    nextNodeId: uuid("next_node_id"),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("chatbot_nodes_flow_idx").on(t.flowId)],
);

export const chatbotFlowVersions = pgTable(
  "chatbot_flow_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    flowId: uuid("flow_id")
      .notNull()
      .references(() => chatbotFlows.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    snapshot: jsonb("snapshot").$type<Record<string, unknown>>().notNull(),
    note: text("note"),
    publishedBy: uuid("published_by").references(() => users.id, { onDelete: "set null" }),
    publishedByName: text("published_by_name"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("chatbot_flow_versions_idx").on(t.flowId, t.version)],
);

// Uso e custo de IA (spec 11.7). Cada linha = uma conversa atendida por IA em
// produção, com o nº de requisições feitas ao modelo, o nível de modelo usado
// (roteamento econômico/equilibrado/máximo) e o custo estimado em centavos.
// O painel de custo agrega por período, por agente e por nível de modelo, e
// compara o consumo com o limite de IA do plano. agentId pode ficar nulo se o
// agente for apagado — guardamos o nome para o histórico não perder a origem.
export const aiUsageEvents = pgTable(
  "ai_usage_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id").references(() => clinics.id, { onDelete: "set null" }),
    agentId: uuid("agent_id").references(() => aiAgents.id, { onDelete: "set null" }),
    agentName: text("agent_name").notNull(),
    channel: aiUsageChannelEnum("channel").notNull(),
    modelTier: aiModelTierEnum("model_tier").notNull(),
    requests: integer("requests").notNull().default(1),
    costCents: integer("cost_cents").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("ai_usage_company_created_idx").on(t.companyId, t.createdAt),
    index("ai_usage_agent_idx").on(t.agentId),
  ],
);

// Conversas atendidas pela IA em produção (spec 11.5). Cada linha = uma conversa
// com seu desfecho, canal, agente e sinais (guardrail/erro/pergunta sem resposta).
// agentId pode ficar nulo se o agente for apagado; guardamos o nome. flagged marca
// uma resposta ruim sinalizada para revisão; unansweredQuestion vira item de to-do
// da base de conhecimento. Conteúdo clínico não vive aqui (são conversas de
// recepção/comercial) — o detalhe respeita o mesmo gate de IA do resto do módulo.
export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    clinicId: uuid("clinic_id").references(() => clinics.id, { onDelete: "set null" }),
    agentId: uuid("agent_id").references(() => aiAgents.id, { onDelete: "set null" }),
    agentName: text("agent_name").notNull(),
    channel: aiUsageChannelEnum("channel").notNull(),
    contactName: text("contact_name").notNull(),
    outcome: aiConversationOutcomeEnum("outcome").notNull(),
    handoffReason: text("handoff_reason"),
    unansweredQuestion: text("unanswered_question"),
    hadGuardrail: boolean("had_guardrail").notNull().default(false),
    hadError: boolean("had_error").notNull().default(false),
    messageCount: integer("message_count").notNull().default(0),
    flagged: boolean("flagged").notNull().default(false),
    flagNote: text("flag_note"),
    flaggedBy: uuid("flagged_by").references(() => users.id, { onDelete: "set null" }),
    flaggedByName: text("flagged_by_name"),
    flaggedAt: timestamp("flagged_at", { withTimezone: true }),
    // Virou item de conhecimento? (evita duplicar a mesma pergunta sem resposta)
    resolvedToKnowledge: boolean("resolved_to_knowledge").notNull().default(false),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("ai_conv_company_started_idx").on(t.companyId, t.startedAt),
    index("ai_conv_outcome_idx").on(t.outcome),
  ],
);

// Turnos (transcript) de uma conversa monitorada. annotation só nos turnos do
// agente (fluxo/conhecimento/ferramenta/guardrail/handoff).
export const aiConversationTurns = pgTable(
  "ai_conversation_turns",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    role: aiConvTurnRoleEnum("role").notNull(),
    text: text("text").notNull(),
    annotation: jsonb("annotation").$type<ConvTurnAnnotation>(),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("ai_conv_turns_conv_idx").on(t.conversationId, t.position)],
);

// Configuração de roteamento de modelo e controle de custo por empresa (spec
// 11.8). Uma linha por empresa (lazy-init com os padrões). Os níveis por tarefa
// nunca podem exceder o que o plano permite — isso é reforçado na gravação
// (clampToPlan) e as opções acima do plano aparecem bloqueadas na UI.
export const aiRoutingSettings = pgTable(
  "ai_routing_settings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    preference: aiRoutingPreferenceEnum("preference").notNull().default("balanced"),
    // Tarefa simples (classificação/triagem) → modelo mais barato capaz.
    simpleTier: aiModelTierEnum("simple_tier").notNull().default("economical"),
    // Resposta de conversa do dia a dia.
    replyTier: aiModelTierEnum("reply_tier").notNull().default("balanced"),
    // Raciocínio complexo (casos difíceis).
    complexTier: aiModelTierEnum("complex_tier").notNull().default("balanced"),
    // Cache de perguntas repetidas (reduz custo).
    cachingEnabled: boolean("caching_enabled").notNull().default(true),
    // Quanto conhecimento puxar por resposta (mais = melhor resposta, mais custo).
    retrievalDepth: aiRetrievalDepthEnum("retrieval_depth").notNull().default("standard"),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedByName: text("updated_by_name"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("ai_routing_company_unique").on(t.companyId)],
);

// Atribuição de canal e cobertura (spec 11.9). Uma linha por (empresa, canal),
// com o comportamento em horário comercial e fora dele — para cada canal ter
// exatamente um comportamento definido a cada momento. agentId/flowId só valem
// quando o modo os exige; ficam nulos nos demais (e são zerados na gravação).
export const aiChannelAssignments = pgTable(
  "ai_channel_assignments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    companyId: uuid("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "cascade" }),
    channel: aiUsageChannelEnum("channel").notNull(),
    businessMode: aiChannelModeEnum("business_mode").notNull().default("unassigned"),
    businessAgentId: uuid("business_agent_id").references(() => aiAgents.id, { onDelete: "set null" }),
    businessFlowId: uuid("business_flow_id").references(() => chatbotFlows.id, { onDelete: "set null" }),
    afterMode: aiChannelModeEnum("after_mode").notNull().default("unassigned"),
    afterAgentId: uuid("after_agent_id").references(() => aiAgents.id, { onDelete: "set null" }),
    afterFlowId: uuid("after_flow_id").references(() => chatbotFlows.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedByName: text("updated_by_name"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("ai_channel_company_channel_unique").on(t.companyId, t.channel)],
);

export const companiesRelations = relations(companies, ({ many }) => ({
  clinics: many(clinics),
  users: many(users),
  roles: many(roles),
}));

export const rolesRelations = relations(roles, ({ one, many }) => ({
  company: one(companies, { fields: [roles.companyId], references: [companies.id] }),
  users: many(users),
}));

export const usersRelations = relations(users, ({ one }) => ({
  company: one(companies, { fields: [users.companyId], references: [companies.id] }),
  customRole: one(roles, { fields: [users.customRoleId], references: [roles.id] }),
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
export type TaskStatus = (typeof taskStatusEnum.enumValues)[number];
export type TaskPriority = (typeof taskPriorityEnum.enumValues)[number];
export type TaskType = (typeof taskTypeEnum.enumValues)[number];
export type TaskSource = (typeof taskSourceEnum.enumValues)[number];
export type TaskRecurrence = (typeof taskRecurrenceEnum.enumValues)[number];
export type AiAgentStatus = (typeof aiAgentStatusEnum.enumValues)[number];
export type AiAgentRole = (typeof aiAgentRoleEnum.enumValues)[number];
export type AiModelTier = (typeof aiModelTierEnum.enumValues)[number];
export type KbSourceType = (typeof kbSourceTypeEnum.enumValues)[number];
export type KbSourceStatus = (typeof kbSourceStatusEnum.enumValues)[number];
export type KbScope = (typeof kbScopeEnum.enumValues)[number];
export type ChatbotNodeKind = (typeof chatbotNodeKindEnum.enumValues)[number];
export type AiUsageChannel = (typeof aiUsageChannelEnum.enumValues)[number];
export type AiConversationOutcome = (typeof aiConversationOutcomeEnum.enumValues)[number];
export type AiConvTurnRole = (typeof aiConvTurnRoleEnum.enumValues)[number];
export type AiRoutingPreference = (typeof aiRoutingPreferenceEnum.enumValues)[number];
export type AiRetrievalDepth = (typeof aiRetrievalDepthEnum.enumValues)[number];
export type AiChannelMode = (typeof aiChannelModeEnum.enumValues)[number];
export type AutomationStatus = (typeof automationStatusEnum.enumValues)[number];
export type AutomationRunStatus = (typeof automationRunStatusEnum.enumValues)[number];
export type AutomationFailCode = (typeof automationFailCodeEnum.enumValues)[number];
export type AutomationTrigger = (typeof automationTriggerEnum.enumValues)[number];
export type ReminderType = (typeof reminderTypeEnum.enumValues)[number];
export type ReminderChannel = (typeof reminderChannelEnum.enumValues)[number];
