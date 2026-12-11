// Assinatura da clínica no Ophex (spec 9.3). Config de planos, limites e helpers
// puros (sem imports server-only). O billing real (Stripe) é da Fase 4; limites e
// faturas são simulados aqui, honestamente rotulados.

export type PlanId = "essencial" | "profissional" | "premium";

export type PlanLimits = {
  users: number;
  messages: number; // por mês
  ai: number; // ações de IA por mês
  files: number; // arquivos armazenados
};

export type Plan = {
  id: PlanId;
  name: string;
  priceCents: number;
  limits: PlanLimits;
  highlights: string[];
};

export const PLANS: Record<PlanId, Plan> = {
  essencial: {
    id: "essencial",
    name: "Essencial",
    priceCents: 19700,
    limits: { users: 3, messages: 500, ai: 50, files: 200 },
    highlights: ["Até 3 usuários", "Agenda, pacientes e cobranças", "WhatsApp e automações básicas"],
  },
  profissional: {
    id: "profissional",
    name: "Profissional",
    priceCents: 34700,
    limits: { users: 10, messages: 2000, ai: 300, files: 1000 },
    highlights: ["Até 10 usuários", "Tudo do Essencial", "IA clínica e construtor de agentes"],
  },
  premium: {
    id: "premium",
    name: "Premium",
    priceCents: 49700,
    limits: { users: 30, messages: 8000, ai: 1500, files: 5000 },
    highlights: ["Até 30 usuários", "Tudo do Profissional", "Limites ampliados e prioridade"],
  },
};

export const PLAN_ORDER: PlanId[] = ["essencial", "profissional", "premium"];

export function isPlan(v: string): v is PlanId {
  return v === "essencial" || v === "profissional" || v === "premium";
}

// ---- Recursos por plano (gating, spec 9/15.2) -------------------------------
// As chaves casam com o catálogo FEATURE_GATES do back-office (lib/platform/plans).
// O plano Essencial é o inicial, útil para um médico solo: núcleo + lembretes +
// recepção com IA (agent_builder). O Profissional acrescenta IA clínica, canais
// extras e relatórios; o Premium acrescenta múltiplas unidades e API.
export type FeatureKey =
  | "ai_clinical"
  | "agent_builder"
  | "automations"
  | "report_builder"
  | "instagram"
  | "google_calendar"
  | "multi_clinic"
  | "api_access";

export const FEATURE_LABEL: Record<FeatureKey, string> = {
  ai_clinical: "IA clínica",
  agent_builder: "Construtor de agentes",
  automations: "Automações",
  report_builder: "Relatórios personalizados",
  instagram: "Instagram",
  google_calendar: "Google Agenda",
  multi_clinic: "Múltiplas unidades",
  api_access: "Acesso via API",
};

const ESSENCIAL_FEATURES: FeatureKey[] = ["automations", "agent_builder"];
const PROFISSIONAL_FEATURES: FeatureKey[] = [...ESSENCIAL_FEATURES, "ai_clinical", "report_builder", "instagram", "google_calendar"];
const PREMIUM_FEATURES: FeatureKey[] = [...PROFISSIONAL_FEATURES, "multi_clinic", "api_access"];

export const PLAN_FEATURES: Record<PlanId, FeatureKey[]> = {
  essencial: ESSENCIAL_FEATURES,
  profissional: PROFISSIONAL_FEATURES,
  premium: PREMIUM_FEATURES,
};

export const ALL_FEATURES: FeatureKey[] = PREMIUM_FEATURES;

export function isFeatureKey(v: string): v is FeatureKey {
  return (ALL_FEATURES as string[]).includes(v);
}

export function planHasFeature(plan: PlanId, key: FeatureKey): boolean {
  return PLAN_FEATURES[plan].includes(key);
}

// Menor plano (na ordem comercial) que libera o recurso — usado na mensagem de
// "faça upgrade para liberar".
export function minPlanForFeature(key: FeatureKey): PlanId {
  return PLAN_ORDER.find((p) => PLAN_FEATURES[p].includes(key)) ?? "premium";
}

export const subStatusLabel: Record<string, string> = {
  trialing: "Em teste",
  active: "Ativa",
  past_due: "Pagamento em atraso",
  canceled: "Cancelada",
  suspended: "Suspensa",
};
export const subStatusBadge: Record<string, string> = {
  trialing: "badge-info",
  active: "badge-success",
  past_due: "badge-danger",
  canceled: "badge-muted",
  suspended: "badge-danger",
};

// Os quatro medidores de uso vs. limite (spec 9.3).
export type MeterKey = "users" | "messages" | "ai" | "files";

export const METER_LABEL: Record<MeterKey, string> = {
  users: "Usuários",
  messages: "Mensagens no mês",
  ai: "Ações de IA no mês",
  files: "Arquivos armazenados",
};

// O que acontece ao atingir o limite de cada medidor (degradação graciosa, 9.3).
export const METER_AT_LIMIT: Record<MeterKey, string> = {
  users: "Novos usuários ficam bloqueados até liberar espaço ou subir de plano.",
  messages: "Envios adicionais ficam bloqueados no mês; o recebimento continua.",
  ai: "A IA passa a usar o chatbot de menu; a redação por IA fica indisponível até o próximo ciclo.",
  files: "Novos anexos ficam bloqueados até liberar espaço ou subir de plano.",
};

export function meterPct(used: number, limit: number): number {
  if (limit <= 0) return 100;
  return Math.min(100, Math.round((used / limit) * 100));
}
export function isApproaching(used: number, limit: number): boolean {
  return limit > 0 && used / limit >= 0.8 && used < limit;
}
export function isOverLimit(used: number, limit: number): boolean {
  return limit > 0 && used >= limit;
}

// Compara dois planos para a prévia de mudança (o que muda antes de confirmar).
export function planDelta(from: PlanId, to: PlanId): "upgrade" | "downgrade" | "same" {
  const a = PLAN_ORDER.indexOf(from);
  const b = PLAN_ORDER.indexOf(to);
  return b > a ? "upgrade" : b < a ? "downgrade" : "same";
}
