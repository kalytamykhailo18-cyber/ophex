// Planos e preços da plataforma (spec 15.2) — regras puras do back-office.
// Catálogo de recursos que um plano pode liberar, limites e validação. Sem
// acesso a banco ou sessão.

export type FeatureGate = { key: string; label: string; desc: string };

// Recursos que um plano pode liberar. As chaves são estáveis; os rótulos são
// o que o operador vê ao montar o plano.
export const FEATURE_GATES: FeatureGate[] = [
  { key: "ai_clinical", label: "IA clínica", desc: "Rascunho de nota, transcrição e resumo de consulta." },
  { key: "agent_builder", label: "Construtor de agentes", desc: "Montar agentes de IA e base de conhecimento." },
  { key: "automations", label: "Automações", desc: "Fluxos de recuperação, retorno, aniversário e lembretes." },
  { key: "report_builder", label: "Relatórios personalizados", desc: "Montar relatórios além dos prontos." },
  { key: "instagram", label: "Instagram", desc: "Canal de Instagram no inbox." },
  { key: "google_calendar", label: "Google Agenda", desc: "Sincronizar a agenda com o Google." },
  { key: "multi_clinic", label: "Múltiplas unidades", desc: "Mais de uma clínica na mesma conta." },
  { key: "api_access", label: "Acesso via API", desc: "Integração externa pela API da plataforma." },
];

export function featureLabel(key: string): string {
  return FEATURE_GATES.find((f) => f.key === key)?.label ?? key;
}

export function isFeatureKey(key: string): boolean {
  return FEATURE_GATES.some((f) => f.key === key);
}

// Limites editáveis de um plano.
export type LimitKey = "maxUsers" | "maxMessages" | "maxAi" | "maxFiles";

export const LIMIT_FIELDS: { key: LimitKey; label: string; min: number }[] = [
  { key: "maxUsers", label: "Usuários", min: 1 },
  { key: "maxMessages", label: "Mensagens no mês", min: 0 },
  { key: "maxAi", label: "Ações de IA no mês", min: 0 },
  { key: "maxFiles", label: "Arquivos armazenados", min: 0 },
];

export const TRIAL_MAX_DAYS = 180;

// Normaliza uma chave digitada pelo operador (slug minúsculo com underscore).
export function slugifyPlanKey(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

export function clampTrialDays(raw: number): number {
  if (!Number.isFinite(raw)) return 14;
  return Math.max(0, Math.min(TRIAL_MAX_DAYS, Math.trunc(raw)));
}

export function clampLimit(raw: number, min: number): number {
  if (!Number.isFinite(raw)) return min;
  return Math.max(min, Math.trunc(raw));
}

export function clampPriceCents(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.trunc(raw));
}
