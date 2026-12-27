// Role-based access control: the capability catalog, the built-in matrix, and
// pure helpers for working with a resolved capability list.
//
// This is the single source of truth for "which capability unlocks which
// module/action". It is a pure module (no server-only imports) so the server
// can enforce it and the layout can hand the allowed capability list to the
// client nav to render.
//
// Two layers sit on top of this file:
//   - A user's BASE role (users.role) carries job semantics (a doctor signs
//     encounters; an owner can never be locked out) and picks a default
//     capability set from MATRIX below.
//   - A company may define CUSTOM roles (the roles table) that override that
//     default with a hand-picked capability list. The effective list for the
//     logged-in user is resolved once in src/lib/auth.ts (needs the DB) and
//     carried on CurrentUser.capabilities; guards check that list, not the enum.

import type { Role } from "@/db/schema";

export type Capability =
  | "dashboard.view"
  | "agenda.view"
  | "patients.view"
  | "crm.view"
  | "inbox.view"
  | "finance.view"
  | "finance.books"
  | "automations.view"
  | "ai.view"
  | "tasks.view"
  | "settings.view"
  | "billing.manage";

export const ALL_CAPABILITIES: Capability[] = [
  "dashboard.view",
  "agenda.view",
  "patients.view",
  "crm.view",
  "inbox.view",
  "finance.view",
  "finance.books",
  "automations.view",
  "ai.view",
  "tasks.view",
  "settings.view",
  "billing.manage",
];

// Human labels for the role builder UI (pt-BR, client-facing).
export const CAPABILITY_LABELS: Record<Capability, { title: string; hint: string }> = {
  "dashboard.view": { title: "Painel", hint: "Ver o painel com indicadores da clínica." },
  "agenda.view": { title: "Agenda", hint: "Ver e gerenciar a agenda de consultas." },
  "patients.view": { title: "Pacientes e prontuário", hint: "Acessar a lista de pacientes e o prontuário." },
  "crm.view": { title: "Funil (CRM)", hint: "Acessar o funil de captação e as etapas do paciente." },
  "inbox.view": { title: "Mensagens", hint: "Acessar a caixa de mensagens do WhatsApp." },
  "finance.view": { title: "Financeiro", hint: "Ver e lançar cobranças e recebimentos." },
  "finance.books": { title: "Contas e conciliação", hint: "Contas a pagar/receber e conciliação com o provedor. Acesso financeiro restrito (não o balcão)." },
  "automations.view": { title: "Automações", hint: "Criar e gerenciar lembretes e follow-ups automáticos." },
  "ai.view": { title: "Assistente (IA)", hint: "Configurar e usar o assistente da clínica." },
  "tasks.view": {
    title: "Tarefas",
    hint: "Ver e trabalhar as próprias tarefas. Ver as da equipe e atribuir a outros dependem do papel de gestão.",
  },
  "settings.view": {
    title: "Administração",
    hint: "Gerenciar equipe, papéis e configurações da empresa. Concede controle administrativo.",
  },
  "billing.manage": {
    title: "Assinatura Ophex",
    hint: "Gerenciar o plano, o pagamento e as faturas da clínica no Ophex. Normalmente só o dono.",
  },
};

// The default matrix, mirroring the pages spec (section 16):
// - owner / admin: full access, including administration (settings.view).
// - manager: runs day-to-day operations across every module, but NOT company
//   administration (no settings.view) — this is what separates a manager from
//   an admin.
// - doctor: clinical and scheduling only (no commercial, finance, automations,
//   AI config or administration).
// - secretary: front desk (dashboard, agenda, patients, CRM, inbox, finance),
//   no automations, no AI config, no administration.
const MATRIX: Record<Role, Capability[]> = {
  owner: [...ALL_CAPABILITIES],
  // Admin runs the whole workspace but the Ophex subscription/billing is the
  // owner's by default (spec 9.3); an admin only gets it via an explicit custom
  // role. So admin's default is everything EXCEPT billing.manage.
  admin: ALL_CAPABILITIES.filter((c) => c !== "billing.manage"),
  manager: [
    "dashboard.view",
    "agenda.view",
    "patients.view",
    "crm.view",
    "inbox.view",
    "finance.view",
    "finance.books",
    "automations.view",
    "ai.view",
    "tasks.view",
  ],
  doctor: ["dashboard.view", "agenda.view", "patients.view", "tasks.view"],
  secretary: [
    "dashboard.view",
    "agenda.view",
    "patients.view",
    "crm.view",
    "inbox.view",
    "finance.view",
    "tasks.view",
  ],
};

// The default capability set a base role grants when no custom role applies.
export function defaultCapabilitiesFor(role: Role): Capability[] {
  return MATRIX[role] ?? [];
}

// Narrow an arbitrary string (e.g. a value stored in the roles table) to a known
// capability, dropping anything we do not recognize. Keeps a stale/garbage value
// in the DB from ever reading as a grant.
export function isCapability(value: string): value is Capability {
  return (ALL_CAPABILITIES as string[]).includes(value);
}

export function sanitizeCapabilities(values: readonly string[]): Capability[] {
  const seen = new Set<Capability>();
  for (const v of values) if (isCapability(v)) seen.add(v);
  // Keep catalog order so the list is stable and predictable.
  return ALL_CAPABILITIES.filter((c) => seen.has(c));
}

// As permissões que um ator pode CONCEDER ao montar/editar um papel personalizado:
// nunca além das próprias. Sem este teto, qualquer pessoa com settings.view podia
// criar um papel com permissões que ela mesma não tem (ex.: billing.manage, que é
// deliberadamente negada ao admin — spec 9.3, billing é do dono) e se autoatribuir,
// escalando privilégio. O dono tem todas, então concede qualquer uma.
export function grantableCapabilities(actor: {
  role: Role;
  capabilities: readonly Capability[];
}): Capability[] {
  if (actor.role === "owner") return [...ALL_CAPABILITIES];
  const have = new Set(actor.capabilities);
  return ALL_CAPABILITIES.filter((c) => have.has(c));
}

// Check a resolved capability list (the effective set carried on CurrentUser).
export function hasCap(capabilities: readonly Capability[], cap: Capability): boolean {
  return capabilities.includes(cap);
}
