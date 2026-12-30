// Categorização e rótulos para a revisão da trilha de auditoria (Fase 7 §5.3).
// A trilha cobre toda ação sensível (dezenas de namespaces de "action"); aqui
// agrupamos por categoria para que a equipe consiga revisar — inclusive TODA
// ação da IA, que tem categoria própria.

export type AuditCategory =
  | "ia"
  | "seguranca"
  | "clinico"
  | "agenda"
  | "mensagens"
  | "financeiro"
  | "assinatura"
  | "automacao"
  | "lgpd"
  | "config"
  | "outros";

export const AUDIT_CATEGORIES: { key: AuditCategory; label: string }[] = [
  { key: "ia", label: "Inteligência artificial" },
  { key: "seguranca", label: "Acesso e segurança" },
  { key: "clinico", label: "Clínico" },
  { key: "agenda", label: "Agenda" },
  { key: "mensagens", label: "Mensagens" },
  { key: "financeiro", label: "Financeiro" },
  { key: "assinatura", label: "Assinatura e plano" },
  { key: "automacao", label: "Automação" },
  { key: "lgpd", label: "LGPD e dados" },
  { key: "config", label: "Configuração" },
  { key: "outros", label: "Outros" },
];

// Prefixo da action (antes do primeiro ponto) -> categoria.
const PREFIX_CATEGORY: Record<string, AuditCategory> = {
  ai: "ia",
  ai_agent: "ia",
  access: "seguranca",
  auth: "seguranca",
  clinical: "clinico",
  clinical_doc: "clinico",
  rx: "clinico",
  exam: "clinico",
  procedure: "clinico",
  referral: "clinico",
  dental_entry: "clinico",
  session_package: "clinico",
  patient: "clinico",
  appointment: "agenda",
  availability: "agenda",
  waitlist: "agenda",
  professional: "agenda",
  reminder: "agenda",
  conversation: "mensagens",
  whatsapp: "mensagens",
  chatbot_flow: "mensagens",
  quick_reply: "mensagens",
  template: "mensagens",
  announcement: "mensagens",
  notifications: "mensagens",
  payment: "financeiro",
  payable: "financeiro",
  receivable: "financeiro",
  settlement: "financeiro",
  asaas: "financeiro",
  tiss_guide: "financeiro",
  tiss_batch: "financeiro",
  insurer: "financeiro",
  insurance_plan: "financeiro",
  operator: "financeiro",
  books: "financeiro",
  service: "financeiro",
  billing: "assinatura",
  plan: "assinatura",
  tenant: "assinatura",
  automation: "automacao",
  automation_run: "automacao",
  pipeline: "automacao",
  lgpd: "lgpd",
  data: "lgpd",
  dataop: "lgpd",
  user: "config",
  role: "config",
  team: "config",
  clinic: "config",
  company: "config",
  integration: "config",
  custom_field: "config",
  doc_template: "config",
  stock: "config",
  support: "config",
  migration: "config",
  assignment: "config",
  flag: "config",
};

export function auditCategory(action: string): AuditCategory {
  const prefix = action.split(".")[0] ?? "";
  return PREFIX_CATEGORY[prefix] ?? "outros";
}

// Todos os prefixos de ação conhecidos (parte antes do primeiro ponto).
export const AUDIT_PREFIXES: string[] = Object.keys(PREFIX_CATEGORY);

// Prefixos que pertencem a uma categoria. "outros" é o conjunto complementar
// (ações cujo prefixo não está no mapa), então aqui devolve vazio e o chamador
// trata por negação de todos os prefixos conhecidos.
export function prefixesForCategory(cat: AuditCategory): string[] {
  return Object.entries(PREFIX_CATEGORY)
    .filter(([, c]) => c === cat)
    .map(([p]) => p);
}

// Uma ação é da IA quando foi registrada pelo runtime/gestão do agente.
export function isAiAction(action: string, actorName: string | null): boolean {
  return action.startsWith("ai.") || action.startsWith("ai_agent.") || (actorName?.startsWith("Agente:") ?? false);
}

// Eventos de segurança destacados.
export const DANGER_ACTIONS = new Set(["access.denied", "auth.login_failed"]);

// Rótulos amigáveis dos eventos mais comuns; o restante cai num humanizador.
const ACTION_LABEL: Record<string, string> = {
  "role.create": "Papel criado",
  "role.update": "Papel alterado",
  "role.delete": "Papel excluído",
  "user.create": "Membro adicionado",
  "user.update": "Acesso alterado",
  "access.denied": "Acesso negado",
  "auth.login": "Entrada",
  "auth.logout": "Saída",
  "auth.login_failed": "Falha no login",
  "auth.password_change": "Senha alterada",
  "auth.password_reset": "Senha redefinida",
  "auth.sessions_revoked": "Sessões encerradas",
  "lgpd.consent": "Consentimento LGPD",
  "lgpd.export": "Exportação de dados (LGPD)",
  "lgpd.anonymize": "Anonimização (LGPD)",
  "lgpd.retention": "Retenção de dados (LGPD)",
  "ai.quota.exceeded": "IA: limite do plano atingido",
  "clinical.record.open": "Prontuário aberto",
  "clinical.record.open_restricted": "Prontuário aberto (subconjunto administrativo)",
  "clinical.timeline.view": "Conteúdo clínico visto na linha do tempo",
};

// Humaniza uma action desconhecida: "clinical_doc.sign_request" -> "Documento clínico: sign request".
function humanize(action: string): string {
  const [prefix, ...rest] = action.split(".");
  const head = (prefix ?? "").replace(/_/g, " ");
  const tail = rest.join(" ").replace(/[._]/g, " ");
  const cap = head.charAt(0).toUpperCase() + head.slice(1);
  return tail ? `${cap}: ${tail}` : cap;
}

export function actionLabel(action: string): string {
  if (ACTION_LABEL[action]) return ACTION_LABEL[action];
  // Ferramenta de IA: ai.tool.<key> -> "IA: <key legível>".
  if (action.startsWith("ai.tool.")) return `IA: ${action.slice("ai.tool.".length).replace(/[._]/g, " ")}`;
  return humanize(action);
}
