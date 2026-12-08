// §11.7 Uso e custo de IA — helpers puros (sem efeito de servidor).
// Toda a aritmética de custo e de limite vive aqui para poder ser testada
// isoladamente e reutilizada pelo painel (/ia/uso), pela exportação CSV e pela
// lógica de alerta. Nada aqui lê banco nem sessão.
import type { AiModelTier, AiUsageChannel } from "@/db/schema";
import { modelTierLabel } from "@/lib/ai-agents";

// Custo estimado por REQUISIÇÃO ao modelo, em centavos de real, por nível de
// roteamento. Valores ilustrativos de operação (não são o preço de tabela do
// provedor); a UI sempre deixa claro que é uma estimativa. Econômico barato,
// máxima qualidade caro — é o que dá sentido ao roteamento como controle de custo.
export const TIER_COST_CENTS: Record<AiModelTier, number> = {
  economical: 1,
  balanced: 4,
  highest: 15,
};

export const TIER_ORDER: AiModelTier[] = ["economical", "balanced", "highest"];

// Custo estimado (centavos) de N requisições num dado nível.
export function estimateCostCents(tier: AiModelTier, requests: number): number {
  return TIER_COST_CENTS[tier] * Math.max(0, requests);
}

// Formata centavos de real como "R$ 12,34" (pt-BR). Mantido simples e puro.
export function formatBRL(cents: number): string {
  const v = (Math.max(0, Math.round(cents)) / 100).toFixed(2).replace(".", ",");
  // separador de milhar
  const [int, dec] = v.split(",");
  const withThousands = int.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `R$ ${withThousands},${dec}`;
}

export const usageChannelLabel: Record<AiUsageChannel, string> = {
  whatsapp: "WhatsApp",
  instagram: "Instagram",
  email: "E-mail",
};

export function tierLabel(tier: string): string {
  return modelTierLabel[tier] ?? tier;
}

export type UsageRow = {
  agentId: string | null;
  agentName: string;
  channel: AiUsageChannel;
  modelTier: AiModelTier;
  requests: number;
  costCents: number;
};

export type UsageTotals = {
  conversations: number; // nº de eventos (cada evento = 1 conversa atendida)
  requests: number; // soma das requisições ao modelo
  costCents: number; // soma do custo estimado
};

export function totalsOf(rows: UsageRow[]): UsageTotals {
  return rows.reduce<UsageTotals>(
    (acc, r) => ({
      conversations: acc.conversations + 1,
      requests: acc.requests + r.requests,
      costCents: acc.costCents + r.costCents,
    }),
    { conversations: 0, requests: 0, costCents: 0 },
  );
}

export type AgentUsage = {
  agentId: string | null;
  agentName: string;
  conversations: number;
  requests: number;
  costCents: number;
};

// Agrega por agente (por nome; agentId pode ser nulo se o agente foi apagado).
export function byAgent(rows: UsageRow[]): AgentUsage[] {
  const map = new Map<string, AgentUsage>();
  for (const r of rows) {
    const key = r.agentId ?? `name:${r.agentName}`;
    const cur =
      map.get(key) ??
      { agentId: r.agentId, agentName: r.agentName, conversations: 0, requests: 0, costCents: 0 };
    cur.conversations += 1;
    cur.requests += r.requests;
    cur.costCents += r.costCents;
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => b.costCents - a.costCents);
}

export type TierUsage = {
  tier: AiModelTier;
  label: string;
  requests: number;
  costCents: number;
  requestPct: number; // % das requisições do período neste nível
};

// Repartição por nível de modelo (roteamento). Sempre devolve os três níveis,
// na ordem econômico → equilíbrio → máximo, mesmo os zerados (a UI mostra a
// distribuição completa). requestPct soma ~100 quando há requisições.
export function byTier(rows: UsageRow[]): TierUsage[] {
  const totalReq = rows.reduce((s, r) => s + r.requests, 0);
  return TIER_ORDER.map((tier) => {
    const sub = rows.filter((r) => r.modelTier === tier);
    const requests = sub.reduce((s, r) => s + r.requests, 0);
    const costCents = sub.reduce((s, r) => s + r.costCents, 0);
    return {
      tier,
      label: tierLabel(tier),
      requests,
      costCents,
      requestPct: totalReq > 0 ? Math.round((requests / totalReq) * 100) : 0,
    };
  });
}

export type LimitState = {
  used: number;
  limit: number;
  pct: number; // 0..∞ (pode passar de 100 se estourou)
  approaching: boolean; // >= threshold e < 100
  atLimit: boolean; // >= 100
  threshold: number;
  remaining: number; // nunca negativo
};

// Estado do consumo do período contra o limite de IA do plano. O limite conta
// REQUISIÇÕES ao modelo (é o que o plano tarifa como "ações de IA"). threshold é
// o % a partir do qual o painel avisa que está chegando perto do teto.
export function limitState(usedRequests: number, planLimit: number, threshold: number): LimitState {
  const limit = Math.max(0, planLimit);
  const pct = limit > 0 ? Math.round((usedRequests / limit) * 100) : 0;
  const atLimit = limit > 0 && usedRequests >= limit;
  const approaching = !atLimit && limit > 0 && pct >= threshold;
  return {
    used: usedRequests,
    limit,
    pct,
    approaching,
    atLimit,
    threshold,
    remaining: Math.max(0, limit - usedRequests),
  };
}

// Mensagem fixa de degradação graciosa: ao atingir o teto, a IA não "cai"; ela
// passa a usar o chatbot de menu e/ou um humano. O paciente nunca fica sem
// resposta. (spec 11.7 — continuidade de atendimento)
export const DEGRADATION_NOTE =
  "Ao atingir o limite, a IA passa a usar o chatbot de menu e/ou encaminhar para um atendente — o paciente nunca fica sem resposta.";
