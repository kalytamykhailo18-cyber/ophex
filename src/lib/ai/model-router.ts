import "server-only";
import type { AiModelTier } from "@/db/schema";

/**
 * §10.1 — Camada de roteamento de modelos. Uma única interface escolhe, por
 * tarefa, o modelo MAIS BARATO CAPAZ, entre provedores (OpenAI e/ou Google). Os
 * módulos pedem por TAREFA; não sabem nem se importam de qual provedor veio o
 * modelo. Trocar o catálogo ou um provedor é configuração, não mexe no chamador.
 *
 * "Capaz" = o modelo atende até um nível (maxTier). Para uma tarefa que exige o
 * nível T, os capazes são os de maxTier >= T; entre eles, escolhe o de menor
 * custo. Assim o econômico vai no modelo baratinho e o complexo sobe só o
 * necessário — o controle de custo que a especificação pede.
 */

export type Provider = "openai" | "google";
export type RouteTask = "triage" | "reply" | "complex" | "retrieval";

export type ModelSpec = {
  provider: Provider;
  model: string;
  maxTier: AiModelTier;
  costCents: number; // custo estimado por requisição (centavos de R$)
};

// Catálogo multi-provedor. Valores ilustrativos de operação (não a tabela do
// provedor); o que importa é a ordenação por custo dentro de cada capacidade.
export const MODEL_CATALOG: ModelSpec[] = [
  { provider: "google", model: "gemini-flash-lite-latest", maxTier: "economical", costCents: 1 },
  { provider: "openai", model: "gpt-4o-mini", maxTier: "balanced", costCents: 2 },
  { provider: "google", model: "gemini-flash-latest", maxTier: "balanced", costCents: 3 },
  { provider: "google", model: "gemini-pro-latest", maxTier: "highest", costCents: 12 },
  { provider: "openai", model: "gpt-4o", maxTier: "highest", costCents: 15 },
];

const TIER_RANK: Record<AiModelTier, number> = { economical: 0, balanced: 1, highest: 2 };

// O maior (mais capaz) entre dois níveis.
export function higherTier(a: AiModelTier, b: AiModelTier): AiModelTier {
  return TIER_RANK[a] >= TIER_RANK[b] ? a : b;
}

export type RoutingTiers = {
  simpleTier: AiModelTier;
  replyTier: AiModelTier;
  complexTier: AiModelTier;
};

export const DEFAULT_ROUTING: RoutingTiers = {
  simpleTier: "economical",
  replyTier: "balanced",
  complexTier: "balanced",
};

// Nível exigido por tarefa, segundo as preferências de roteamento da empresa.
export function requiredTierFor(task: RouteTask, tiers: RoutingTiers): AiModelTier {
  switch (task) {
    case "triage":
      return tiers.simpleTier;
    case "reply":
      return tiers.replyTier;
    case "complex":
      return tiers.complexTier;
    case "retrieval":
      return "economical"; // recuperação é barata por natureza
  }
}

// O modelo mais barato capaz de atender o nível exigido. Determinístico: empata
// pelo nome do modelo para ser estável entre execuções.
export function pickModelForTier(required: AiModelTier): ModelSpec {
  const capable = MODEL_CATALOG.filter((m) => TIER_RANK[m.maxTier] >= TIER_RANK[required]);
  const pool = capable.length ? capable : MODEL_CATALOG;
  return [...pool].sort((a, b) => a.costCents - b.costCents || a.model.localeCompare(b.model))[0];
}

// Interface única: dado a tarefa e as preferências, devolve o modelo escolhido.
export function routeModel(task: RouteTask, tiers: RoutingTiers = DEFAULT_ROUTING): ModelSpec {
  return pickModelForTier(requiredTierFor(task, tiers));
}
