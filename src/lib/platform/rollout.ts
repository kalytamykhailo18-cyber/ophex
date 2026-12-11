// §15.6 Anúncios e feature flags — regras puras de direcionamento e avaliação.
// Sem acesso a banco; serve tanto o back-office quanto a avaliação no app do
// inquilino. O gating por plano continua vivendo em lib/billing; aqui é a camada
// de liberação em etapas (rollout) por cima dele.
import { PLAN_ORDER, PLANS, type PlanId } from "@/lib/billing";

export type FlagState = "off" | "cohort" | "on" | "killed";

export const FLAG_STATE_LABEL: Record<FlagState, string> = {
  off: "Desligado",
  cohort: "Em etapas",
  on: "Ligado para todos",
  killed: "Kill-switch",
};
export const FLAG_STATE_BADGE: Record<FlagState, string> = {
  off: "badge-muted",
  cohort: "badge-info",
  on: "badge-success",
  killed: "badge-danger",
};
export const FLAG_STATES: FlagState[] = ["off", "cohort", "on", "killed"];

export type AnnouncementLevel = "info" | "update" | "maintenance";
export const ANNOUNCEMENT_LEVEL_LABEL: Record<AnnouncementLevel, string> = {
  info: "Aviso",
  update: "Novidade",
  maintenance: "Manutenção",
};
export const ANNOUNCEMENT_LEVEL_BADGE: Record<AnnouncementLevel, string> = {
  info: "badge-muted",
  update: "badge-info",
  maintenance: "badge-warn",
};
export const ANNOUNCEMENT_LEVELS: AnnouncementLevel[] = ["info", "update", "maintenance"];

// Papéis do inquilino que podem ser alvo de um anúncio (spec 15.6: por papel).
export type TenantRole = "owner" | "admin" | "manager" | "doctor" | "secretary";
export const TENANT_ROLE_LABEL: Record<TenantRole, string> = {
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  doctor: "Profissional",
  secretary: "Secretaria",
};
export const TENANT_ROLES: TenantRole[] = ["owner", "admin", "manager", "doctor", "secretary"];

// Planos disponíveis para direcionamento (do catálogo estático de billing).
export const TARGET_PLANS: { key: PlanId; name: string }[] = PLAN_ORDER.map((p) => ({ key: p, name: PLANS[p].name }));

// Avalia uma flag para um inquilino. killed e off desligam; on liga para todos;
// cohort liga só se o plano OU o id da empresa estiver no alvo. O kill-switch
// vence qualquer alvo — é a reversão instantânea sem depender de limpar o alvo.
export function evalFlag(
  state: FlagState,
  targetPlans: string[],
  targetCompanyIds: string[],
  ctx: { plan: string | null; companyId: string },
): boolean {
  if (state === "killed" || state === "off") return false;
  if (state === "on") return true;
  // cohort
  return (!!ctx.plan && targetPlans.includes(ctx.plan)) || targetCompanyIds.includes(ctx.companyId);
}

// Um anúncio casa com o inquilino quando o alvo de plano e o alvo de papel batem.
// Alvo vazio = todos (sem restrição naquela dimensão).
export function announcementMatches(
  targetPlans: string[],
  targetRoles: string[],
  ctx: { plan: string | null; role: string },
): boolean {
  const planOk = targetPlans.length === 0 || (!!ctx.plan && targetPlans.includes(ctx.plan));
  const roleOk = targetRoles.length === 0 || targetRoles.includes(ctx.role);
  return planOk && roleOk;
}

// Normaliza uma lista de alvos vinda do formulário contra um conjunto permitido,
// tirando duplicatas e valores inválidos.
export function sanitizeTargets(raw: string[], allowed: readonly string[]): string[] {
  const set = new Set(allowed);
  return Array.from(new Set(raw.filter((v) => set.has(v))));
}

// Chave de flag: minúscula, sem espaços, só letras/números/_; para criar flags novas.
export function slugifyFlagKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}
