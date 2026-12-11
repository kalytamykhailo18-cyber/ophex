// RBAC do back-office (spec 15.0: menor privilégio entre operadores). Papéis
// distintos: support (apoio), billing (comercial/financeiro da plataforma),
// engineering (saúde técnica) e admin (acesso total). A maioria dos operadores
// é support, não admin.
export type OperatorRole = "support" | "billing" | "engineering" | "admin";

export type OperatorCapability =
  | "tenants.view" // ver inquilinos e seus metadados
  | "tenants.suspend" // suspender / reativar
  | "tenants.plan" // trocar plano / estender teste
  | "billing.manage" // faturamento da plataforma (spec 15.3): faturas, dunning, crédito
  | "support.access" // abrir acesso de suporte com motivo (spec 15.1/15.5)
  | "platform.rollout" // anúncios e feature flags / liberação em etapas (spec 15.6)
  | "platform.ops"; // saúde da plataforma e operações de dados (spec 15.7)

export const OPERATOR_ROLE_LABEL: Record<OperatorRole, string> = {
  support: "Suporte",
  billing: "Financeiro",
  engineering: "Engenharia",
  admin: "Administrador",
};

const MATRIX: Record<OperatorRole, OperatorCapability[]> = {
  // Suporte vê e abre acesso de suporte com motivo, mas não mexe em plano/suspensão.
  support: ["tenants.view", "support.access"],
  // Financeiro cuida de plano, teste, suspensão e faturamento da plataforma.
  billing: ["tenants.view", "tenants.suspend", "tenants.plan", "billing.manage"],
  // Engenharia vê o panorama, cuida da liberação em etapas (anúncios e flags) e
  // da saúde/operações de dados da plataforma.
  engineering: ["tenants.view", "platform.rollout", "platform.ops"],
  // Admin faz tudo.
  admin: ["tenants.view", "tenants.suspend", "tenants.plan", "billing.manage", "support.access", "platform.rollout", "platform.ops"],
};

export function canOp(role: OperatorRole, cap: OperatorCapability): boolean {
  return MATRIX[role]?.includes(cap) ?? false;
}
