// Tarefas e atividades (spec 10). Helpers puros (sem imports server-only) para
// rótulos, prioridades, origem e janelas de prazo. Consumidos tanto pelo
// servidor (ações/páginas) quanto pela renderização de cartões e visões.

import type { TaskStatus, TaskPriority, TaskType, TaskSource, TaskRecurrence } from "@/db/schema";

// Estados em aberto = ainda exigem trabalho (tudo que não está concluído).
export const OPEN_TASK_STATUSES: TaskStatus[] = ["todo", "doing"];
export function isOpenTask(status: string): boolean {
  return status === "todo" || status === "doing";
}

export const taskStatusLabel: Record<string, string> = {
  todo: "A fazer",
  doing: "Em andamento",
  done: "Concluída",
};
export const taskStatusBadge: Record<string, string> = {
  todo: "badge-muted",
  doing: "badge-info",
  done: "badge-success",
};

// Prioridade: rótulo, ordem (para ordenar) e cor do selo.
export const taskPriorityLabel: Record<string, string> = {
  low: "Baixa",
  normal: "Normal",
  high: "Alta",
  urgent: "Urgente",
};
export const taskPriorityBadge: Record<string, string> = {
  low: "badge-muted",
  normal: "badge-muted",
  high: "badge-warn",
  urgent: "badge-danger",
};
// Maior = mais urgente; usado para ordenar listas e o quadro.
export const PRIORITY_ORDER: Record<string, number> = { low: 0, normal: 1, high: 2, urgent: 3 };

export const taskTypeLabel: Record<string, string> = {
  callback: "Retornar contato",
  follow_up: "Acompanhamento",
  document: "Documento",
  result_review: "Revisar resultado",
  internal: "Interna",
};

// Origem da tarefa -> rótulo curto para "criada por ...".
export const taskSourceLabel: Record<string, string> = {
  user: "Pessoa",
  automation: "Automação",
  clinical: "Evento clínico",
  system: "Sistema",
};
// Origens não-humanas ganham um selo discreto no cartão.
export const taskSourceBadge: Record<string, string> = {
  user: "",
  automation: "badge-info",
  clinical: "badge-accent",
  system: "badge-muted",
};

export const taskRecurrenceLabel: Record<string, string> = {
  none: "Não se repete",
  weekly: "Semanal",
  monthly: "Mensal",
};

// Visões de lista (spec 10.1).
export type TaskView = "my" | "team";
export const TASK_VIEW_LABEL: Record<TaskView, string> = {
  my: "Minhas tarefas",
  team: "Tarefas da equipe",
};

// Dias até o vencimento (negativo = atrasada; 0 = vence hoje). Trabalha no fuso
// local em granularidade de dia para alinhar com o que a pessoa vê no cartão.
export function daysUntilDue(due: Date | null, ref: Date = new Date()): number | null {
  if (!due) return null;
  const a = new Date(due); a.setHours(0, 0, 0, 0);
  const b = new Date(ref); b.setHours(0, 0, 0, 0);
  return Math.round((a.getTime() - b.getTime()) / 86400000);
}

// Uma tarefa em aberto está atrasada quando o prazo já passou (dia anterior ou antes).
export function isOverdue(status: string, due: Date | null, ref: Date = new Date()): boolean {
  if (!isOpenTask(status) || !due) return false;
  const d = daysUntilDue(due, ref);
  return d !== null && d < 0;
}

// Rótulo humano do prazo relativo ("Vence hoje", "Atrasada 2 dias", "Em 3 dias").
export function dueLabel(due: Date | null, ref: Date = new Date()): string | null {
  const d = daysUntilDue(due, ref);
  if (d === null) return null;
  if (d < 0) return `Atrasada ${Math.abs(d)} ${Math.abs(d) === 1 ? "dia" : "dias"}`;
  if (d === 0) return "Vence hoje";
  if (d === 1) return "Vence amanhã";
  return `Em ${d} dias`;
}

// Está "sonecada" agora? (oculta das visões de hoje até a data da soneca.)
export function isSnoozed(snoozedUntil: Date | null, ref: Date = new Date()): boolean {
  return !!snoozedUntil && new Date(snoozedUntil).getTime() > ref.getTime();
}

// Avança um instante de prazo pela recorrência, para a próxima instância ao concluir.
export function advanceDueBy(due: Date, recurrence: TaskRecurrence): Date {
  const d = new Date(due);
  if (recurrence === "weekly") d.setDate(d.getDate() + 7);
  else if (recurrence === "monthly") d.setMonth(d.getMonth() + 1);
  return d;
}

// Extrai @menções de um comentário (nomes de usuário simples: letras, números, ponto).
// Devolve os termos sem o @, em minúsculas, sem duplicatas.
export function extractMentions(body: string): string[] {
  const out = new Set<string>();
  const re = /@([\p{L}][\p{L}\p{N}._-]{1,40})/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) out.add(m[1].toLowerCase());
  return [...out];
}

// Papéis de gestão que enxergam a equipe inteira e atribuem a outros (spec 10.1/16).
export const TASK_MANAGEMENT_ROLES = ["owner", "admin", "manager"] as const;
export function canManageTeamTasks(role: string): boolean {
  return (TASK_MANAGEMENT_ROLES as readonly string[]).includes(role);
}

export type { TaskStatus, TaskPriority, TaskType, TaskSource, TaskRecurrence };
