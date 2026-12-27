// Tarefas e atividades (spec 10). Helpers puros (sem imports server-only) para
// rótulos, prioridades, origem e janelas de prazo. Consumidos tanto pelo
// servidor (ações/páginas) quanto pela renderização de cartões e visões.

import type { TaskStatus, TaskPriority, TaskType, TaskSource, TaskRecurrence } from "@/db/schema";
import { saoPauloCalendarDateUtc, parseSaoPauloLocal, SP_TZ } from "@/lib/tz";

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

// Dias até o vencimento (negativo = atrasada; 0 = vence hoje). Granularidade de
// dia no fuso da clínica (Brasília), não no do servidor (UTC): dueAt é um instante;
// comparar o dia-calendário SP de cada um evita que, perto da meia-noite SP, uma
// tarefa "que vence hoje" apareça como "amanhã"/"ontem" (o servidor roda UTC, já no
// dia seguinte). Alinha com o dia que a pessoa vê no cartão.
export function daysUntilDue(due: Date | null, ref: Date = new Date()): number | null {
  if (!due) return null;
  const a = saoPauloCalendarDateUtc(due).getTime();
  const b = saoPauloCalendarDateUtc(ref).getTime();
  return Math.round((a - b) / 86400000);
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
  if (recurrence === "weekly") {
    // +7 dias é duração fixa; Brasília não tem horário de verão, então somar
    // 7×24h preserva exatamente a hora de parede uma semana depois.
    return new Date(due.getTime() + 7 * 86400000);
  }
  if (recurrence === "monthly") {
    // Avança um mês no calendário CIVIL de Brasília, preservando dia + hora de
    // parede, com clamp ao último dia do mês destino. O setMonth cru (que rodava
    // no fuso do servidor, UTC) estourava o fim de mês: uma tarefa do dia 30/31
    // PULAVA um mês inteiro (30/jan virava 02/mar, não 28/fev) e ainda lia o mês
    // no fuso errado perto da virada do dia.
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: SP_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(due);
    const g: Record<string, string> = {};
    for (const p of parts) if (p.type !== "literal") g[p.type] = p.value;
    const y = Number(g.year), mo = Number(g.month), day = Number(g.day);
    const hh = Number(g.hour) % 24, mm = Number(g.minute);
    const targetY = mo === 12 ? y + 1 : y;
    const targetMo = mo === 12 ? 1 : mo + 1; // 1-indexado
    const lastDay = new Date(Date.UTC(targetY, targetMo, 0)).getUTCDate(); // último dia do mês destino
    const targetDay = Math.min(day, lastDay);
    const pad = (n: number) => String(n).padStart(2, "0");
    return parseSaoPauloLocal(`${targetY}-${pad(targetMo)}-${pad(targetDay)}T${pad(hh)}:${pad(mm)}`) ?? new Date(due);
  }
  return new Date(due);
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
