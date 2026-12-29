// §14.12 Preferências de notificação — catálogo de eventos/canais (puro) e
// resolução das preferências efetivas (pessoal → padrão do papel → sistema). Alguns
// eventos são críticos e não podem ser totalmente silenciados (o canal no app fica
// sempre ligado). Cada evento exige uma capability, então só aparece para quem o usa.

export type NotifChannel = "inapp" | "email";
export const CHANNELS: { key: NotifChannel; label: string }[] = [
  { key: "inapp", label: "No app" },
  { key: "email", label: "E-mail" },
];

export type NotifPref = { inapp: boolean; email: boolean };
export type NotifPrefMap = Record<string, NotifPref>;

export type NotifEvent = {
  key: string;
  label: string;
  desc: string;
  cap?: string; // capability exigida para o evento aparecer
  // true = crítico para todos; "owner" = crítico só para o dono.
  critical?: boolean | "owner";
  default: NotifPref;
};

export const NOTIF_EVENTS: NotifEvent[] = [
  { key: "new_conversation", label: "Nova conversa atribuída", desc: "Quando uma conversa do inbox é atribuída a você.", cap: "inbox.view", default: { inapp: true, email: false } },
  { key: "mention", label: "Menção em nota interna", desc: "Quando um colega menciona você (@) numa nota interna do inbox.", cap: "inbox.view", default: { inapp: true, email: false } },
  { key: "task_assigned", label: "Tarefa atribuída a você", desc: "Quando uma tarefa é atribuída a você ou à sua equipe.", cap: "tasks.view", default: { inapp: true, email: false } },
  { key: "task_due", label: "Tarefa vencendo", desc: "Quando uma tarefa sob sua responsabilidade vence ou está atrasada.", cap: "tasks.view", default: { inapp: true, email: false } },
  { key: "task_mentioned", label: "Menção em tarefa", desc: "Quando um colega menciona você (@) num comentário de tarefa.", cap: "tasks.view", default: { inapp: true, email: false } },
  { key: "appointment_request", label: "Pedido de agendamento", desc: "Quando chega um novo pedido de consulta.", cap: "agenda.view", default: { inapp: true, email: true } },
  { key: "payment_received", label: "Pagamento recebido", desc: "Quando um pagamento de paciente é confirmado.", cap: "finance.view", default: { inapp: true, email: false } },
  { key: "automation_error", label: "Erro em automação", desc: "Quando uma automação falha ao executar.", cap: "automations.view", default: { inapp: true, email: true } },
  { key: "low_stock", label: "Estoque baixo", desc: "Quando um material cruza o nível mínimo (consumo em procedimento ou baixa manual).", cap: "finance.books", default: { inapp: true, email: false } },
  { key: "daily_digest", label: "Resumo diário", desc: "Um resumo do dia, por e-mail.", cap: "dashboard.view", default: { inapp: false, email: true } },
  { key: "reports", label: "Relatórios agendados", desc: "Quando um relatório agendado fica pronto.", cap: "dashboard.view", default: { inapp: true, email: true } },
  { key: "security", label: "Segurança da conta", desc: "Login novo, troca de senha e sessões. O aviso no app não pode ser desligado; o e-mail é opcional.", critical: true, default: { inapp: true, email: true } },
  { key: "dispute", label: "Contestação de pagamento", desc: "Disputa/estorno de cobrança (crítico para o dono).", cap: "finance.view", critical: "owner", default: { inapp: true, email: true } },
];

const BY_KEY = new Map(NOTIF_EVENTS.map((e) => [e.key, e]));
export const notifEvent = (k: string): NotifEvent | undefined => BY_KEY.get(k);

export function isCriticalFor(ev: NotifEvent, role: string): boolean {
  if (ev.critical === true) return true;
  if (ev.critical === "owner") return role === "owner";
  return false;
}

// Eventos que a pessoa vê (tem a capability; eventos sem cap aparecem para todos).
export function visibleEvents(caps: string[], role: string): NotifEvent[] {
  return NOTIF_EVENTS.filter((e) => {
    if (e.cap && !caps.includes(e.cap)) return false;
    // "dispute" só interessa a quem lida com dinheiro E é crítico ao dono; mostramos
    // a quem tem finance.view (a criticidade é aplicada no resolve).
    return true;
  });
}

export type QuietHours = { enabled: boolean; start: string; end: string };
export const DEFAULT_QUIET: QuietHours = { enabled: false, start: "21:00", end: "07:00" };

// Resolve as preferências efetivas por evento, aplicando a criticidade (o canal no
// app de um evento crítico fica sempre ligado, mesmo que a pessoa tente desligar).
export function resolvePrefs(
  userPrefs: NotifPrefMap | null,
  roleDefault: NotifPrefMap | null,
  caps: string[],
  role: string,
): { event: NotifEvent; pref: NotifPref; critical: boolean }[] {
  return visibleEvents(caps, role).map((ev) => {
    const base = userPrefs?.[ev.key] ?? roleDefault?.[ev.key] ?? ev.default;
    const critical = isCriticalFor(ev, role);
    const pref: NotifPref = { inapp: critical ? true : base.inapp, email: base.email };
    return { event: ev, pref, critical };
  });
}

// Alguém desligou tudo que podia? (para avisar o que será perdido)
export function allSilenced(resolved: { pref: NotifPref; critical: boolean }[]): boolean {
  return resolved.every((r) => r.critical || (!r.pref.inapp && !r.pref.email));
}
