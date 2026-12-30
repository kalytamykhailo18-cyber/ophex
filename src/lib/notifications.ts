// §14.12 Preferências de notificação — catálogo de eventos/canais (puro) e
// resolução das preferências efetivas (pessoal → padrão do papel → sistema). Alguns
// eventos são críticos e não podem ser totalmente silenciados (o canal no app fica
// sempre ligado). Cada evento exige uma capability, então só aparece para quem o usa.

export type NotifChannel = "inapp" | "email";
export const CHANNELS: { key: NotifChannel; label: string }[] = [
  { key: "inapp", label: "No app" },
  { key: "email", label: "E-mail" },
];

// Entrega por e-mail depende de um provedor de envio contratado (ver dispatchEmail
// em notify.ts). Enquanto não houver, a preferência de e-mail pode ser salva mas
// nenhum e-mail é enviado — a UI mostra isso com honestidade (sem prometer um envio
// que não acontece). Fonte única: ligar aqui quando o provedor for provisionado.
export const EMAIL_DELIVERY_ENABLED = false;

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
  { key: "new_message", label: "Nova mensagem recebida", desc: "Quando chega uma nova mensagem numa conversa que está atribuída a você.", cap: "inbox.view", default: { inapp: true, email: false } },
  { key: "new_lead", label: "Novo lead atribuído", desc: "Quando um lead da página de captação é distribuído a você.", cap: "crm.view", default: { inapp: true, email: false } },
  { key: "mention", label: "Menção em nota interna", desc: "Quando um colega menciona você (@) numa nota interna do inbox.", cap: "inbox.view", default: { inapp: true, email: false } },
  { key: "task_assigned", label: "Tarefa atribuída a você", desc: "Quando uma tarefa é atribuída a você ou à sua equipe.", cap: "tasks.view", default: { inapp: true, email: false } },
  { key: "task_due", label: "Tarefa vencendo", desc: "Quando uma tarefa sob sua responsabilidade vence ou está atrasada.", cap: "tasks.view", default: { inapp: true, email: false } },
  { key: "task_mentioned", label: "Menção em tarefa", desc: "Quando um colega menciona você (@) num comentário de tarefa.", cap: "tasks.view", default: { inapp: true, email: false } },
  { key: "appointment_request", label: "Pedido de agendamento", desc: "Quando chega um novo pedido de consulta.", cap: "agenda.view", default: { inapp: true, email: true } },
  { key: "appointment_canceled", label: "Consulta cancelada", desc: "Quando o paciente cancela a consulta (pelo link ou pela assistente), liberando o horário.", cap: "agenda.view", default: { inapp: true, email: false } },
  { key: "appointment_rescheduled", label: "Consulta remarcada", desc: "Quando o paciente remarca a consulta (pelo link ou pela assistente), mudando o horário.", cap: "agenda.view", default: { inapp: true, email: false } },
  { key: "appointment_no_show", label: "Falta registrada", desc: "Quando o balcão marca que o paciente faltou, liberando o horário do profissional.", cap: "agenda.view", default: { inapp: true, email: false } },
  { key: "appointment_reminder_staff", label: "Lembrete de consulta (sua agenda)", desc: "Aviso no horário do lembrete sobre uma consulta que se aproxima na sua agenda, quando a regra de lembrete está marcada para avisar o profissional.", cap: "agenda.view", default: { inapp: true, email: false } },
  { key: "payment_received", label: "Pagamento recebido", desc: "Quando um pagamento de paciente é confirmado.", cap: "finance.view", default: { inapp: true, email: false } },
  { key: "payment_overdue", label: "Cobrança vencida", desc: "Quando uma cobrança de paciente passa do vencimento sem pagamento.", cap: "finance.view", default: { inapp: true, email: false } },
  { key: "payment_refunded", label: "Estorno confirmado", desc: "Quando um pagamento de paciente é estornado (total ou parcial), inclusive pelo painel do provedor.", cap: "finance.view", default: { inapp: true, email: false } },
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

// Hora atual "HH:MM" no fuso informado (o servidor roda em UTC; o horário de
// silêncio é hora-de-parede da clínica — converte na borda, §2 "localizado").
// Fuso inválido: devolve "" e o chamador trata como "não suprime" (fail-open —
// um aviso a mais é melhor do que um aviso perdido por config de fuso ruim).
export function currentHmInZone(now: Date, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(now);
    const h = parts.find((p) => p.type === "hour")?.value ?? "";
    const m = parts.find((p) => p.type === "minute")?.value ?? "";
    return h && m ? `${h}:${m}` : "";
  } catch {
    return "";
  }
}

// O instante `now` cai dentro do horário de silêncio configurado? Usado para NÃO
// disparar push no aparelho da pessoa durante a janela que ela definiu (§13); o
// aviso no app segue gravado (ela lê quando abrir) e eventos críticos ignoram o
// silêncio (o chamador decide). Comparação lexicográfica de "HH:MM" (zero-padded).
export function inQuietHours(quiet: QuietHours, now: Date, timeZone: string): boolean {
  if (!quiet.enabled) return false;
  const { start, end } = quiet;
  if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end) || start === end) return false;
  const cur = currentHmInZone(now, timeZone);
  if (!cur) return false; // fuso inválido: não suprime
  // Janela que vira a meia-noite (ex.: 21:00 → 07:00): dentro se cur >= start OU cur < end.
  if (start > end) return cur >= start || cur < end;
  // Janela no mesmo dia (ex.: 12:00 → 14:00): dentro se start <= cur < end.
  return cur >= start && cur < end;
}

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
