// §12 Automações — helpers puros (sem efeito de servidor). Rótulos de estado,
// resumos em linguagem de clínica de gatilho/condições/ações, catálogo de passos
// com risco/plano, modelos prontos e o resumo de saúde das execuções. Nada aqui
// lê banco.
import type { AutomationStep, AutomationCondition, AutomationStatus, AutomationTrigger, AutomationRunStatus } from "@/db/schema";

export { triggerLabel } from "@/lib/format";

export const statusLabel: Record<AutomationStatus, string> = {
  draft: "Rascunho",
  active: "Ativa",
  paused: "Pausada",
  archived: "Arquivada",
};
export const statusBadge: Record<AutomationStatus, string> = {
  draft: "bg-zinc-100 text-zinc-700",
  active: "bg-emerald-100 text-emerald-800",
  paused: "bg-amber-100 text-amber-800",
  archived: "bg-zinc-100 text-zinc-500",
};

export const runStatusLabel: Record<AutomationRunStatus, string> = {
  success: "Concluído",
  failed: "Falhou",
  skipped: "Pulado",
  running: "Em andamento",
};
export const runStatusBadge: Record<AutomationRunStatus, string> = {
  success: "bg-emerald-100 text-emerald-800",
  failed: "bg-red-100 text-red-800",
  skipped: "bg-zinc-100 text-zinc-700",
  running: "bg-amber-100 text-amber-800",
};

// Catálogo de passos de ação, em linguagem de clínica. money/plan marcam passos
// que gastam dinheiro ou exigem plano — checados na gravação, nunca no runtime.
export const STEP_KINDS: Record<AutomationStep["kind"], { label: string; risk: "safe" | "money" }> = {
  message: { label: "Enviar mensagem", risk: "safe" },
  task: { label: "Criar tarefa", risk: "safe" },
  notify: { label: "Avisar a equipe", risk: "safe" },
  move_stage: { label: "Mover etapa no funil", risk: "safe" },
  tag: { label: "Adicionar/remover etiqueta", risk: "safe" },
  wait: { label: "Esperar", risk: "safe" },
  payment_link: { label: "Enviar link de pagamento", risk: "money" },
  stop_sequence: { label: "Encerrar a sequência", risk: "safe" },
  start_sequence: { label: "Iniciar outra sequência", risk: "safe" },
  branch: { label: "Ramificar (se/senão)", risk: "safe" },
};

export function stepSummary(step: AutomationStep): string {
  if (step.kind === "wait" && step.delayHours != null) {
    const d = step.delayHours;
    return d % 24 === 0 ? `Esperar ${d / 24} dia(s)` : `Esperar ${d}h`;
  }
  const base = STEP_KINDS[step.kind]?.label ?? step.kind;
  return step.detail ? `${base}: ${step.detail}` : base;
}

export function actionsSummary(steps: AutomationStep[]): string {
  if (!steps || steps.length === 0) return "Sem ações ainda";
  return steps.map(stepSummary).join(" · ");
}

export function conditionsSummary(conds: AutomationCondition[]): string {
  if (!conds || conds.length === 0) return "Sem condições (vale para todos)";
  return conds.map((c) => c.readout).join(" e ");
}

export const EXIT_LABELS: Record<string, string> = {
  booked: "quando agendar",
  paid: "quando pagar",
  replied: "quando responder",
  opted_out: "quando pedir para sair",
  canceled: "quando cancelar",
  manual: "quando removido manualmente",
};
export function exitSummary(keys: string[]): string {
  if (!keys || keys.length === 0) return "Sem saída automática definida";
  return keys.map((k) => EXIT_LABELS[k] ?? k).join(", ");
}

// Frase de gatilho em linguagem simples (o "quando").
export const TRIGGER_SENTENCE: Record<AutomationTrigger, string> = {
  appointment_reminder: "quando chegar a hora do lembrete da consulta",
  post_visit_followup: "após a consulta do paciente",
  birthday: "no aniversário do contato",
  lead_reactivation: "quando um lead ficar parado",
  no_show_recovery: "quando o paciente faltar à consulta",
  payment_overdue: "quando uma cobrança ficar vencida",
  payment_paid: "quando um pagamento for confirmado",
  new_lead: "quando um novo lead entrar",
  stage_change: "quando o contato mudar de etapa no funil",
};

export type AutomationTemplate = {
  key: string;
  name: string;
  trigger: AutomationTrigger;
  description: string;
  conditions: AutomationCondition[];
  actions: AutomationStep[];
  exitOn: string[];
};

export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    key: "no_show",
    name: "Recuperação de falta",
    trigger: "no_show_recovery",
    description: "Quando o paciente falta, oferece reagendar e para assim que ele remarca.",
    conditions: [],
    actions: [
      { kind: "wait", label: "Esperar", delayHours: 2 },
      { kind: "message", label: "Enviar mensagem", detail: "Sentimos sua falta — quer reagendar?" },
      { kind: "wait", label: "Esperar", delayHours: 48 },
      { kind: "notify", label: "Avisar a equipe", detail: "Paciente não remarcou" },
    ],
    exitOn: ["booked", "opted_out"],
  },
  {
    key: "post_consult",
    name: "Check-in pós-consulta",
    trigger: "post_visit_followup",
    description: "Um dia após a consulta, pergunta como o paciente está e abre caminho para o retorno.",
    conditions: [],
    actions: [
      { kind: "wait", label: "Esperar", delayHours: 24 },
      { kind: "message", label: "Enviar mensagem", detail: "Como você está depois da consulta?" },
    ],
    exitOn: ["replied", "opted_out"],
  },
  {
    key: "birthday",
    name: "Mensagem de aniversário",
    trigger: "birthday",
    description: "Envia uma saudação no aniversário do contato.",
    conditions: [{ readout: "o contato autorizou receber mensagens" }],
    actions: [{ kind: "message", label: "Enviar mensagem", detail: "Feliz aniversário!" }],
    exitOn: ["opted_out"],
  },
  {
    key: "lead_nudge",
    name: "Lead sem resposta",
    trigger: "lead_reactivation",
    description: "Quando um lead não responde em 2 dias, envia um follow-up e para se ele responder.",
    conditions: [{ readout: "o lead ainda não respondeu" }],
    actions: [
      { kind: "wait", label: "Esperar", delayHours: 48 },
      { kind: "message", label: "Enviar mensagem", detail: "Ainda podemos ajudar? Responda por aqui." },
    ],
    exitOn: ["replied", "booked", "opted_out"],
  },
];
export const templateByKey = Object.fromEntries(AUTOMATION_TEMPLATES.map((t) => [t.key, t]));

// Saúde recente a partir das execuções (mais recentes primeiro esperado).
export type RunLite = { status: AutomationRunStatus; reason: string | null; createdAt: Date | string };
export function runHealth(runs: RunLite[]): { failures: number; total: number; lastReason: string | null; hasErrors: boolean } {
  const failures = runs.filter((r) => r.status === "failed").length;
  const lastFail = runs.find((r) => r.status === "failed");
  return { failures, total: runs.length, lastReason: lastFail?.reason ?? null, hasErrors: failures > 0 };
}

export function isStatus(v: string | undefined): v is AutomationStatus {
  return v === "draft" || v === "active" || v === "paused" || v === "archived";
}
