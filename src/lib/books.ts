// Contas a pagar/receber e conciliação (spec 9.2). Helpers puros (sem imports
// server-only) para rótulos, categorias e envelhecimento (aging).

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
export function daysOverdue(due: Date | null, ref: Date = new Date()): number {
  if (!due) return 0;
  const a = new Date(due); a.setHours(0, 0, 0, 0);
  const b = new Date(ref); b.setHours(0, 0, 0, 0);
  return Math.floor((b.getTime() - a.getTime()) / 86400000);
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
  if (recurrence === "weekly") d.setDate(d.getDate() + 7);
  else if (recurrence === "monthly") d.setMonth(d.getMonth() + 1);
  else return dateIso;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
