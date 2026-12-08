// §13.8 Construtor de relatórios — catálogo puro de assuntos e campos, mais os
// helpers de validação. Sem imports de servidor: a página e as ações validam a
// configuração aqui; a execução da consulta vive em report-builder-server.ts.
//
// Princípios 13.8/13.0: só assuntos e campos que o papel pode ver são oferecidos
// (cada assunto declara a capability dos dados); um relatório salvo roda sempre no
// escopo de quem abre, nunca com a visão mais ampla do autor.
import type { Capability } from "@/lib/rbac";
import type { SavedReportConfig } from "@/db/schema";
import { isRange } from "@/lib/reports";

export type FieldKind = "enum" | "user" | "service" | "text";
export type Opt = { value: string; label: string };

export type DimField = {
  key: string;
  label: string;
  kind: FieldKind;
  // Opções fixas (enum): servem ao filtro e à tradução do valor no resultado.
  options?: Opt[];
};
export type SumField = { key: string; label: string; currency?: boolean };

export type Subject = {
  key: string;
  label: string;
  hint: string;
  cap: Capability;
  dims: DimField[];
  sums: SumField[];
};

const stageOpts: Opt[] = [
  { value: "lead", label: "Lead" },
  { value: "contacted", label: "Em contato" },
  { value: "scheduled", label: "Agendado" },
  { value: "attended", label: "Atendido" },
  { value: "follow_up", label: "Acompanhamento" },
];
const apptStatusOpts: Opt[] = [
  { value: "scheduled", label: "Agendada" },
  { value: "pending_payment", label: "Aguardando pagamento" },
  { value: "confirmed", label: "Confirmada" },
  { value: "done", label: "Concluída" },
  { value: "canceled", label: "Cancelada" },
  { value: "no_show", label: "Falta" },
];
const payStatusOpts: Opt[] = [
  { value: "pending", label: "Pendente" },
  { value: "sent", label: "Enviada" },
  { value: "awaiting", label: "Aguardando" },
  { value: "paid", label: "Paga" },
  { value: "partially_paid", label: "Parcial" },
  { value: "refunded", label: "Estornada" },
  { value: "partially_refunded", label: "Estorno parcial" },
  { value: "canceled", label: "Cancelada" },
  { value: "failed", label: "Falhou" },
  { value: "expired", label: "Expirada" },
  { value: "in_dispute", label: "Em disputa" },
];
const payMethodOpts: Opt[] = [
  { value: "pix", label: "PIX" },
  { value: "card", label: "Cartão" },
  { value: "boleto", label: "Boleto" },
];
const taskStatusOpts: Opt[] = [
  { value: "todo", label: "A fazer" },
  { value: "doing", label: "Em andamento" },
  { value: "done", label: "Concluída" },
];
const taskPriorityOpts: Opt[] = [
  { value: "low", label: "Baixa" },
  { value: "normal", label: "Normal" },
  { value: "high", label: "Alta" },
  { value: "urgent", label: "Urgente" },
];
const taskTypeOpts: Opt[] = [
  { value: "callback", label: "Retornar ligação" },
  { value: "follow_up", label: "Acompanhamento" },
  { value: "document", label: "Documento" },
  { value: "result_review", label: "Revisar resultado" },
  { value: "internal", label: "Interna" },
];
const outcomeOpts: Opt[] = [
  { value: "booked", label: "Agendou" },
  { value: "paid", label: "Pagou" },
  { value: "handed_off", label: "Passou para humano" },
  { value: "resolved", label: "Resolvida pela IA" },
  { value: "dropped", label: "Abandonou" },
  { value: "error", label: "Erro" },
];
const channelOpts: Opt[] = [
  { value: "whatsapp", label: "WhatsApp" },
  { value: "instagram", label: "Instagram" },
  { value: "email", label: "E-mail" },
];
const payerOpts: Opt[] = [
  { value: "private", label: "Particular" },
  { value: "insurance", label: "Convênio" },
];
const consentOpts: Opt[] = [
  { value: "unknown", label: "Desconhecido" },
  { value: "granted", label: "Concedido" },
  { value: "withdrawn", label: "Retirado" },
];

export const SUBJECTS: Subject[] = [
  {
    key: "contacts",
    label: "Contatos",
    hint: "Pacientes e leads por etapa, origem e perfil.",
    cap: "patients.view",
    dims: [
      { key: "stage", label: "Etapa do funil", kind: "enum", options: stageOpts },
      { key: "source", label: "Origem", kind: "text" },
      { key: "payerType", label: "Tipo de pagador", kind: "enum", options: payerOpts },
      { key: "consentStatus", label: "Consentimento", kind: "enum", options: consentOpts },
    ],
    sums: [],
  },
  {
    key: "appointments",
    label: "Consultas",
    hint: "Agendamentos por status, profissional e serviço.",
    cap: "agenda.view",
    dims: [
      { key: "status", label: "Status", kind: "enum", options: apptStatusOpts },
      { key: "doctor", label: "Profissional", kind: "user" },
      { key: "service", label: "Serviço", kind: "service" },
    ],
    sums: [],
  },
  {
    key: "charges",
    label: "Cobranças",
    hint: "Cobranças por status e meio, com valores em reais.",
    cap: "finance.view",
    dims: [
      { key: "status", label: "Status", kind: "enum", options: payStatusOpts },
      { key: "method", label: "Meio de pagamento", kind: "enum", options: payMethodOpts },
    ],
    sums: [
      { key: "amount", label: "Valor cobrado", currency: true },
      { key: "received", label: "Valor recebido", currency: true },
    ],
  },
  {
    key: "tasks",
    label: "Tarefas",
    hint: "Tarefas por status, prioridade, tipo e responsável.",
    cap: "tasks.view",
    dims: [
      { key: "status", label: "Status", kind: "enum", options: taskStatusOpts },
      { key: "priority", label: "Prioridade", kind: "enum", options: taskPriorityOpts },
      { key: "type", label: "Tipo", kind: "enum", options: taskTypeOpts },
      { key: "assignee", label: "Responsável", kind: "user" },
    ],
    sums: [],
  },
  {
    key: "conversations",
    label: "Conversas de IA",
    hint: "Conversas por desfecho, canal e agente.",
    cap: "ai.view",
    dims: [
      { key: "outcome", label: "Desfecho", kind: "enum", options: outcomeOpts },
      { key: "channel", label: "Canal", kind: "enum", options: channelOpts },
      { key: "agent", label: "Agente", kind: "text" },
    ],
    sums: [],
  },
];

export const VIZ: Opt[] = [
  { value: "table", label: "Tabela" },
  { value: "bar", label: "Barras" },
];

export const subjectByKey = (key: string): Subject | undefined => SUBJECTS.find((s) => s.key === key);

// Assuntos que o papel pode ver (mesma permissão dos dados).
export function subjectsFor(caps: readonly string[]): Subject[] {
  const set = new Set(caps);
  return SUBJECTS.filter((s) => set.has(s.cap));
}

// Papéis que podem construir/salvar relatórios (spec 13.8). Os demais usam os
// relatórios prontos, mas não o construtor.
export const BUILDER_ROLES = new Set(["owner", "admin", "manager"]);
export function canBuild(role: string): boolean {
  return BUILDER_ROLES.has(role);
}

export function dimByKey(subject: Subject, key: string | null | undefined): DimField | undefined {
  if (!key) return undefined;
  return subject.dims.find((d) => d.key === key);
}
export function sumByKey(subject: Subject, key: string): SumField | undefined {
  return subject.sums.find((s) => s.key === key);
}

// Métricas válidas de um assunto: sempre "count" + uma soma por campo currency.
export function metricsFor(subject: Subject): Opt[] {
  return [{ value: "count", label: "Quantidade" }, ...subject.sums.map((s) => ({ value: `sum:${s.key}`, label: s.label }))];
}
export function metricLabel(subject: Subject, metric: string): string {
  if (metric === "count") return "Quantidade";
  const f = metric.startsWith("sum:") ? sumByKey(subject, metric.slice(4)) : undefined;
  return f ? f.label : "Quantidade";
}
export function isCurrencyMetric(subject: Subject, metric: string): boolean {
  if (!metric.startsWith("sum:")) return false;
  return !!sumByKey(subject, metric.slice(4))?.currency;
}

// Valida e normaliza uma configuração contra o que o papel pode ver. Devolve null
// quando o assunto não é permitido ou não existe — o chamador trata como inválido.
export function normalizeConfig(raw: Partial<SavedReportConfig>, caps: readonly string[]): SavedReportConfig | null {
  const subject = subjectByKey(String(raw.subject ?? ""));
  if (!subject) return null;
  if (!caps.includes(subject.cap)) return null;

  const metrics = metricsFor(subject).map((m) => m.value);
  const metric = raw.metric && metrics.includes(raw.metric) ? raw.metric : "count";

  const groupBy = raw.groupBy && dimByKey(subject, raw.groupBy) ? raw.groupBy : null;
  const range = raw.range && isRange(raw.range) ? raw.range : "30d";
  const viz = raw.viz === "bar" ? "bar" : "table";

  // Filtro: só em dimensões enum (valor dentre as opções conhecidas).
  let filterField: string | null = null;
  let filterValue: string | null = null;
  const ff = dimByKey(subject, raw.filterField ?? undefined);
  if (ff && ff.kind === "enum" && raw.filterValue && ff.options?.some((o) => o.value === raw.filterValue)) {
    filterField = ff.key;
    filterValue = raw.filterValue;
  }
  return { subject: subject.key, metric, groupBy, range, viz, filterField, filterValue };
}
