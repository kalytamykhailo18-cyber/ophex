// §11.5 Monitoramento de conversas de IA — helpers puros (sem efeito de servidor).
// Rótulos/badges de desfecho e as agregações da visão geral (taxa de handoff,
// principais motivos de handoff, perguntas sem resposta). Nada aqui lê banco.
import type { AiConversationOutcome, AiUsageChannel } from "@/db/schema";
import { saoPauloMonthStart, saoPauloDayStart } from "@/lib/tz";

export const OUTCOME_ORDER: AiConversationOutcome[] = [
  "booked",
  "paid",
  "resolved",
  "handed_off",
  "dropped",
  "error",
];

export const outcomeLabel: Record<AiConversationOutcome, string> = {
  booked: "Agendou",
  paid: "Pagou",
  handed_off: "Passou para humano",
  resolved: "Resolvido pela IA",
  dropped: "Abandonou",
  error: "Erro",
};

// Classe de badge (Tailwind) por desfecho — verde para bom, âmbar para handoff,
// cinza para abandono, vermelho para erro.
export const outcomeBadge: Record<AiConversationOutcome, string> = {
  booked: "bg-emerald-100 text-emerald-800",
  paid: "bg-emerald-100 text-emerald-800",
  resolved: "bg-sky-100 text-sky-800",
  handed_off: "bg-amber-100 text-amber-800",
  dropped: "bg-zinc-100 text-zinc-700",
  error: "bg-red-100 text-red-800",
};

export const usageChannelLabel: Record<AiUsageChannel, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  email: "E-mail",
};

export type ConvRow = {
  id: string;
  outcome: AiConversationOutcome;
  channel: AiUsageChannel;
  agentName: string;
  handoffReason: string | null;
  unansweredQuestion: string | null;
  flagged: boolean;
  resolvedToKnowledge: boolean;
};

export type OutcomeCount = { outcome: AiConversationOutcome; label: string; count: number; pct: number };

// Contagem por desfecho, sempre na ordem canônica (inclui os zerados).
export function outcomeCounts(rows: ConvRow[]): OutcomeCount[] {
  const total = rows.length;
  return OUTCOME_ORDER.map((outcome) => {
    const count = rows.filter((r) => r.outcome === outcome).length;
    return { outcome, label: outcomeLabel[outcome], count, pct: total > 0 ? Math.round((count / total) * 100) : 0 };
  });
}

// Taxa de handoff = conversas passadas para humano / total (inteiro, %).
export function handoffRate(rows: ConvRow[]): number {
  if (rows.length === 0) return 0;
  const handed = rows.filter((r) => r.outcome === "handed_off").length;
  return Math.round((handed / rows.length) * 100);
}

export function errorRate(rows: ConvRow[]): number {
  if (rows.length === 0) return 0;
  const n = rows.filter((r) => r.outcome === "error" || r.outcome === "dropped").length;
  return Math.round((n / rows.length) * 100);
}

export type Ranked = { label: string; count: number };

// Principais motivos de handoff (agrupa handoffReason, ignora vazios).
export function topHandoffReasons(rows: ConvRow[], limit = 5): Ranked[] {
  return rankBy(rows.map((r) => r.handoffReason).filter((s): s is string => !!s && s.trim() !== ""), limit);
}

// Principais perguntas sem resposta AINDA não viradas em conhecimento — é a
// lista de to-do da base de conhecimento (spec 11.5).
export function topUnansweredQuestions(rows: ConvRow[], limit = 8): Ranked[] {
  return rankBy(
    rows
      .filter((r) => !r.resolvedToKnowledge)
      .map((r) => r.unansweredQuestion)
      .filter((s): s is string => !!s && s.trim() !== ""),
    limit,
  );
}

function rankBy(values: string[], limit: number): Ranked[] {
  const map = new Map<string, number>();
  for (const v of values) {
    const key = v.trim();
    map.set(key, (map.get(key) ?? 0) + 1);
  }
  return [...map.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

// Filtros aceitos pela lista (valida contra enums para não confiar em query crua).
export function isOutcome(v: string | undefined): v is AiConversationOutcome {
  return !!v && (OUTCOME_ORDER as string[]).includes(v);
}
export function isChannel(v: string | undefined): v is AiUsageChannel {
  return v === "whatsapp" || v === "instagram" || v === "email";
}

// Períodos de análise, compartilhados pela lista e pela exportação (para o CSV
// sair do mesmo recorte que está na tela). "month" = mês corrente, "prev" = mês
// anterior (com limite superior), "7d" = últimos 7 dias.
export const CONV_PERIODS = ["month", "prev", "7d"] as const;
export type ConvPeriod = (typeof CONV_PERIODS)[number];
export function isConvPeriod(v: unknown): v is ConvPeriod {
  return typeof v === "string" && (CONV_PERIODS as readonly string[]).includes(v);
}
export const CONV_PERIOD_LABEL: Record<ConvPeriod, string> = {
  month: "Este mês",
  prev: "Mês passado",
  "7d": "Últimos 7 dias",
};
export function convPeriodRange(p: ConvPeriod, now = new Date()): { start: Date; end: Date | null } {
  // Fronteiras no fuso da clínica (Brasília), não no do servidor (UTC): senão
  // "Este mês"/"Mês passado" e a janela de 7 dias ficavam ~3h defasados perto da
  // virada, divergindo do resto dos relatórios (reports-server bucketiza em SP).
  const thisMonth = saoPauloMonthStart(now);
  if (p === "prev") {
    const prevMonth = saoPauloMonthStart(new Date(thisMonth.getTime() - 1));
    return { start: prevMonth, end: thisMonth };
  }
  if (p === "7d") {
    return { start: saoPauloDayStart(new Date(now.getTime() - 7 * 86400000)), end: null };
  }
  return { start: thisMonth, end: null };
}
