// Contas a pagar/receber e conciliação (spec 9.2). Helpers puros (sem imports
// server-only) para rótulos, categorias e envelhecimento (aging).
import { saoPauloCalendarDateUtc } from "@/lib/tz";

// Recebíveis em aberto = ainda cobráveis (não pagos/cancelados/estornados/expirados).
export const AR_OPEN_STATUSES = ["pending", "sent", "awaiting", "partially_paid", "failed"] as const;

// Categorias sugeridas de contas a pagar (o usuário pode digitar outra).
export const PAYABLE_CATEGORIES = ["Aluguel", "Folha", "Materiais", "Equipamentos", "Marketing", "Impostos", "Serviços", "Outros"];

export const payableStatusLabel: Record<string, string> = {
  open: "Em aberto",
  paid: "Paga",
  canceled: "Cancelada",
};
export const payableStatusBadge: Record<string, string> = {
  open: "badge-warn",
  paid: "badge-success",
  canceled: "badge-muted",
};
export const recurrenceLabel: Record<string, string> = {
  none: "Sem recorrência",
  weekly: "Semanal",
  monthly: "Mensal",
};

export type AgingBucket = "current" | "d1_30" | "d31_60" | "d61_90" | "d90plus";

export const AGING_LABEL: Record<AgingBucket, string> = {
  current: "Em dia",
  d1_30: "1–30 dias",
  d31_60: "31–60 dias",
  d61_90: "61–90 dias",
  d90plus: "90+ dias",
};

// Dias em atraso a partir de uma data de vencimento (negativo/zero = em dia).
// 'due' é uma data-calendário (coluna date), que chega como meia-noite UTC. "Hoje"
// é a data-calendário no fuso da clínica (Brasília), também como meia-noite UTC —
// senão, perto da meia-noite SP, uma conta vencendo "hoje" aparecia 1 dia atrasada
// (o servidor roda UTC, já no dia seguinte). Compara duas datas-calendário.
export function daysOverdue(due: Date | null, ref: Date = new Date()): number {
  if (!due) return 0;
  const a = Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate());
  const b = saoPauloCalendarDateUtc(ref).getTime();
  return Math.floor((b - a) / 86400000);
}

export function agingBucket(due: Date | null, ref: Date = new Date()): AgingBucket {
  const d = daysOverdue(due, ref);
  if (d <= 0) return "current";
  if (d <= 30) return "d1_30";
  if (d <= 60) return "d31_60";
  if (d <= 90) return "d61_90";
  return "d90plus";
}

// Avança uma data pela recorrência (para gerar a próxima instância de uma conta).
export function advanceByRecurrence(dateIso: string, recurrence: string): string {
  const d = new Date(`${dateIso}T00:00:00`);
  if (recurrence === "weekly") {
    d.setDate(d.getDate() + 7);
  } else if (recurrence === "monthly") {
    // Avanço civil de 1 mês com clamp de fim de mês. O setMonth(+1) direto do JS
    // transborda quando o dia não existe no mês alvo: 31/jan +1 vira 03/mar
    // (fevereiro "estoura"), pulando fevereiro e caindo na data errada; 31/mar
    // viraria 01/mai. Zera para o dia 1 antes de trocar o mês e depois fixa o
    // dia no mínimo entre o original e o último dia do mês alvo. Mesmo clamp de
    // fim de mês usado em computeNextRun (report-schedules) e tasks.advanceDueBy.
    const origDay = d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + 1);
    const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(origDay, lastDay));
  } else {
    return dateIso;
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
