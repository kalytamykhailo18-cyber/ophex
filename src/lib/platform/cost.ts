// Uso e custo da plataforma, proteção de margem (spec 15.4) — regras puras.
// O lado econômico da preocupação do John com custo: estimar o que cada
// inquilino custa (IA, WhatsApp, armazenamento, infra) contra a receita que
// paga, pra achar quem dá prejuízo e alimentar decisões de preço/limite.
import { isPaying } from "@/lib/platform/billing";

// Tarifas estimadas (centavos). A IA usa o custo real já registrado por evento;
// as demais são estimativas por unidade, ajustáveis conforme os provedores.
export const COST_RATES = {
  waConversationCents: 12, // custo médio por conversa de WhatsApp (Meta)
  storageCentsPerGb: 25, // armazenamento por GB/mês
  infraBaselineCents: 1500, // infra fixa por inquilino ativo/mês
};

export type CostBreakdown = {
  aiCents: number;
  waCents: number;
  storageCents: number;
  infraCents: number;
  totalCents: number;
};

export function computeCost(input: { aiCostCents: number; waConversations: number; storageKb: number }): CostBreakdown {
  const aiCents = Math.max(0, Math.round(input.aiCostCents || 0));
  const waCents = Math.max(0, input.waConversations || 0) * COST_RATES.waConversationCents;
  const storageGb = Math.max(0, input.storageKb || 0) / (1024 * 1024);
  const storageCents = Math.round(storageGb * COST_RATES.storageCentsPerGb);
  const infraCents = COST_RATES.infraBaselineCents;
  return { aiCents, waCents, storageCents, infraCents, totalCents: aiCents + waCents + storageCents + infraCents };
}

export function marginCents(revenueCents: number, costCents: number): number {
  return (revenueCents || 0) - (costCents || 0);
}

export function marginPct(revenueCents: number, costCents: number): number {
  if (!revenueCents || revenueCents <= 0) return 0;
  return marginCents(revenueCents, costCents) / revenueCents;
}

export type MarginFlag = "idle" | "loss" | "thin" | "healthy";

// idle: não está pagando agora (teste/suspenso/cancelado) — custo esperado sem
// receita, não é alarme. loss: paga mas o custo come toda a receita. thin:
// margem abaixo de 25%. healthy: ok.
export function marginFlag(status: string, revenueCents: number, costCents: number): MarginFlag {
  if (!isPaying(status)) return "idle";
  if (costCents >= revenueCents) return "loss";
  if (marginCents(revenueCents, costCents) < revenueCents * 0.25) return "thin";
  return "healthy";
}

export const MARGIN_FLAG_LABEL: Record<MarginFlag, string> = {
  idle: "Não cobrando",
  loss: "Prejuízo",
  thin: "Margem baixa",
  healthy: "Saudável",
};
export const MARGIN_FLAG_BADGE: Record<MarginFlag, string> = {
  idle: "badge-muted",
  loss: "badge-danger",
  thin: "badge-warn",
  healthy: "badge-success",
};

// A plataforma como um todo está com a margem apertada? (abaixo de 40% da
// receita, ou custo acima da receita). Dispara o aviso do painel.
export function platformMarginAlert(totalRevenueCents: number, totalCostCents: number): boolean {
  if (totalRevenueCents <= 0) return totalCostCents > 0;
  return marginPct(totalRevenueCents, totalCostCents) < 0.4;
}
