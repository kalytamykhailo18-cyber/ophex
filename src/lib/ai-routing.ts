// §11.8 Roteamento de modelo e controle de custo — helpers puros (sem efeito de
// servidor). Expõe os botões em linguagem de RESULTADO ("favorecer custo",
// "favorecer qualidade"), nunca ajuste cru de modelo. Também garante que nenhuma
// escolha ultrapasse o que o plano permite (clampToPlan) e estima o efeito
// relativo de custo/qualidade de uma configuração.
import type { AiModelTier, AiRoutingPreference, AiRetrievalDepth } from "@/db/schema";
import { planAllowsTier, modelTierLabel } from "@/lib/ai-agents";
import { TIER_COST_CENTS } from "@/lib/ai-cost";
import type { PlanId } from "@/lib/billing";

export type RoutingConfig = {
  preference: AiRoutingPreference;
  simpleTier: AiModelTier;
  replyTier: AiModelTier;
  complexTier: AiModelTier;
  cachingEnabled: boolean;
  retrievalDepth: AiRetrievalDepth;
};

export const DEFAULT_ROUTING: RoutingConfig = {
  preference: "balanced",
  simpleTier: "economical",
  replyTier: "balanced",
  complexTier: "balanced",
  cachingEnabled: true,
  retrievalDepth: "standard",
};

// Presets em linguagem de resultado. Cada um define os níveis por tarefa, a
// profundidade de recuperação e o cache. "favor_quality" pede o nível máximo
// (que só vale a partir do plano Profissional — é clampado na gravação).
export const PREFERENCES: {
  key: AiRoutingPreference;
  label: string;
  hint: string;
  config: Omit<RoutingConfig, "preference">;
}[] = [
  {
    key: "favor_cost",
    label: "Favorecer custo",
    hint: "Usa o modelo mais barato que dá conta e puxa menos conhecimento. Menor custo por conversa.",
    config: { simpleTier: "economical", replyTier: "economical", complexTier: "balanced", cachingEnabled: true, retrievalDepth: "minimal" },
  },
  {
    key: "balanced",
    label: "Equilíbrio",
    hint: "Bom custo-benefício para o dia a dia da recepção. Recomendado para a maioria das clínicas.",
    config: { simpleTier: "economical", replyTier: "balanced", complexTier: "balanced", cachingEnabled: true, retrievalDepth: "standard" },
  },
  {
    key: "favor_quality",
    label: "Favorecer qualidade",
    hint: "Respostas mais sofisticadas, com mais contexto. Maior custo por conversa.",
    config: { simpleTier: "balanced", replyTier: "balanced", complexTier: "highest", cachingEnabled: true, retrievalDepth: "generous" },
  },
];

export const preferenceByKey = Object.fromEntries(PREFERENCES.map((p) => [p.key, p]));

export function preferenceLabel(key: string): string {
  return preferenceByKey[key]?.label ?? key;
}

export const RETRIEVAL_DEPTHS: { key: AiRetrievalDepth; label: string; hint: string }[] = [
  { key: "minimal", label: "Mínima", hint: "Puxa só o trecho mais relevante. Mais barato." },
  { key: "standard", label: "Padrão", hint: "Equilíbrio entre contexto e custo." },
  { key: "generous", label: "Generosa", hint: "Puxa mais conhecimento. Respostas mais completas, mais caro." },
];
export const retrievalLabel: Record<AiRetrievalDepth, string> = {
  minimal: "Mínima",
  standard: "Padrão",
  generous: "Generosa",
};

export const TASK_LABELS = {
  simpleTier: { title: "Triagem e classificação", hint: "Entender a intenção, rotear — tarefa simples." },
  replyTier: { title: "Respostas do dia a dia", hint: "A maior parte das conversas de recepção." },
  complexTier: { title: "Raciocínio complexo", hint: "Casos difíceis que pedem um modelo mais forte." },
} as const;

export const tierLabel = (t: string) => modelTierLabel[t] ?? t;

// Aplica um preset (sem a chave de preferência).
export function applyPreference(key: AiRoutingPreference): RoutingConfig {
  const p = preferenceByKey[key] ?? preferenceByKey["balanced"];
  return { preference: key, ...p.config };
}

// Um preset está realmente ativo quando a config gravada bate com o preset
// DEPOIS de ambos serem clampados ao plano — assim uma escolha que o plano
// rebaixou (ex.: "favorecer qualidade" sem direito ao nível máximo) ainda conta
// como aquele preset (o aviso de clamp explica o porquê), enquanto um ajuste
// fino que diverge de verdade não fica marcado como um preset que não é.
export function configMatchesPreset(cfg: RoutingConfig, key: AiRoutingPreference, plan: PlanId): boolean {
  const preset = clampToPlan(applyPreference(key), plan).config;
  return (
    cfg.simpleTier === preset.simpleTier &&
    cfg.replyTier === preset.replyTier &&
    cfg.complexTier === preset.complexTier &&
    cfg.cachingEnabled === preset.cachingEnabled &&
    cfg.retrievalDepth === preset.retrievalDepth
  );
}

// Qual preset (se algum) a config gravada representa. Prefere a preferência
// gravada quando ela ainda bate; null = "Personalizado" (ajuste fino).
export function matchingPreset(cfg: RoutingConfig, plan: PlanId): AiRoutingPreference | null {
  if (configMatchesPreset(cfg, cfg.preference, plan)) return cfg.preference;
  for (const p of PREFERENCES) if (configMatchesPreset(cfg, p.key, plan)) return p.key;
  return null;
}

// Rebaixa qualquer nível acima do que o plano permite para o maior nível
// permitido. Devolve a config clampada e a lista de campos rebaixados (para a UI
// avisar). É a rede de segurança do "nunca pode exceder o plano" (spec 11.8).
export function clampToPlan(cfg: RoutingConfig, plan: PlanId): { config: RoutingConfig; clamped: string[] } {
  const clamped: string[] = [];
  const fix = (tier: AiModelTier, field: string): AiModelTier => {
    if (!planAllowsTier(plan, tier)) {
      clamped.push(field);
      return "balanced"; // maior nível permitido abaixo de "highest"
    }
    return tier;
  };
  const config: RoutingConfig = {
    ...cfg,
    simpleTier: fix(cfg.simpleTier, TASK_LABELS.simpleTier.title),
    replyTier: fix(cfg.replyTier, TASK_LABELS.replyTier.title),
    complexTier: fix(cfg.complexTier, TASK_LABELS.complexTier.title),
  };
  return { config, clamped };
}

// Estima o efeito relativo de custo de uma configuração, para a UI mostrar
// "Baixo / Médio / Alto" sem prometer um valor em reais. Combina os níveis por
// tarefa (ponderando mais a resposta do dia a dia), um multiplicador de
// recuperação e o desconto do cache.
export type CostProfile = { index: number; level: "Baixo" | "Médio" | "Alto"; qualityNote: string };

export function estimateProfile(cfg: RoutingConfig): CostProfile {
  const tierCost = (t: AiModelTier) => TIER_COST_CENTS[t];
  // Peso: resposta do dia a dia domina o custo real.
  let index = tierCost(cfg.simpleTier) * 0.2 + tierCost(cfg.replyTier) * 0.6 + tierCost(cfg.complexTier) * 0.2;
  const retrievalMult = cfg.retrievalDepth === "minimal" ? 0.85 : cfg.retrievalDepth === "generous" ? 1.25 : 1;
  index *= retrievalMult;
  if (cfg.cachingEnabled) index *= 0.9;
  const level = index <= 2 ? "Baixo" : index <= 6 ? "Médio" : "Alto";
  const qualityNote =
    level === "Baixo"
      ? "Prioriza o menor custo. Respostas diretas."
      : level === "Alto"
        ? "Prioriza a melhor resposta. Custo por conversa maior."
        : "Equilíbrio entre custo e qualidade.";
  return { index: Math.round(index * 100) / 100, level, qualityNote };
}

export function isPreference(v: string | undefined): v is AiRoutingPreference {
  return v === "favor_cost" || v === "balanced" || v === "favor_quality";
}
export function isTier(v: string | undefined): v is AiModelTier {
  return v === "economical" || v === "balanced" || v === "highest";
}
export function isRetrievalDepth(v: string | undefined): v is AiRetrievalDepth {
  return v === "minimal" || v === "standard" || v === "generous";
}
