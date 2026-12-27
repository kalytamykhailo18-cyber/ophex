// §13.9 Entrega agendada e exportações — helpers puros (sem servidor): rótulos,
// cálculo da próxima execução, sensibilidade do relatório e validação de e-mail.
import type { ScheduleRecipient } from "@/db/schema";
import { reportByKey } from "@/lib/reports";
import { parseSaoPauloLocal, SP_TZ } from "@/lib/tz";

export const FREQUENCIES: { value: string; label: string }[] = [
  { value: "daily", label: "Diário" },
  { value: "weekly", label: "Semanal" },
  { value: "monthly", label: "Mensal" },
];
export const FORMATS: { value: string; label: string; hint: string }[] = [
  { value: "in_app", label: "No app", hint: "Cada pessoa abre e vê a própria fatia." },
  { value: "email_csv", label: "E-mail (CSV)", hint: "Envio depende do canal de e-mail conectado." },
];
export const freqLabel = (v: string) => FREQUENCIES.find((f) => f.value === v)?.label ?? v;
export const formatLabel = (v: string) => FORMATS.find((f) => f.value === v)?.label ?? v;

export const STATUS_LABEL: Record<string, string> = {
  pending: "Aguardando próxima execução",
  sent: "Entregue",
  failed: "Falhou",
};
export const STATUS_BADGE: Record<string, string> = {
  pending: "badge-info",
  sent: "badge-success",
  failed: "badge-danger",
};

export function isFrequency(v: string): boolean {
  return FREQUENCIES.some((f) => f.value === v);
}
export function isFormat(v: string): boolean {
  return FORMATS.some((f) => f.value === v);
}

// Próxima execução: a próxima ocorrência a partir de agora, às 08:00 de BRASÍLIA
// (não do servidor). Aproximação honesta — o disparo real é do agendador. O código
// antigo fazia d.setHours(8,...) no processo, que roda em UTC: isso gerava 08:00Z =
// 05:00 em SP, e a tela (fmtDateTime com timeZone America/Sao_Paulo) mostrava a
// "próxima execução" 3h antes do pretendido. Aqui computamos a data CIVIL de SP,
// avançamos civilmente (mês com clamp de fim de mês, como em tasks.advanceDueBy) e
// montamos o instante de 08:00 SP com parseSaoPauloLocal.
export function computeNextRun(freq: string, from: Date = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SP_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(from);
  let y = Number(parts.find((p) => p.type === "year")!.value);
  let mo = Number(parts.find((p) => p.type === "month")!.value); // 1-12
  let d = Number(parts.find((p) => p.type === "day")!.value);
  if (freq === "monthly") {
    let tmo = mo + 1;
    let ty = y;
    if (tmo > 12) { tmo = 1; ty++; }
    const lastDay = new Date(Date.UTC(ty, tmo, 0)).getUTCDate(); // último dia do mês alvo
    y = ty; mo = tmo; d = Math.min(d, lastDay);
  } else {
    // daily (+1) e weekly/default (+7): aritmética civil de dia via rollover do
    // Date.UTC (trata virada de mês/ano sozinho); sem fuso envolvido aqui.
    const step = freq === "daily" ? 1 : 7;
    const nd = new Date(Date.UTC(y, mo - 1, d + step));
    y = nd.getUTCFullYear(); mo = nd.getUTCMonth() + 1; d = nd.getUTCDate();
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const inst = parseSaoPauloLocal(`${y}-${pad(mo)}-${pad(d)}T08:00`);
  return inst ?? new Date(from.getTime() + 86400000);
}

// Relatório sensível? Financeiro, clínico e IA carregam dados sensíveis; enviar por
// e-mail externo exige aprovação do dono/admin (13.9). Para relatórios do
// construtor, cobranças e conversas de IA são sensíveis.
const SENSITIVE_CATEGORIES = new Set(["financeiro", "clinico", "ia"]);
const SENSITIVE_SUBJECTS = new Set(["charges", "conversations"]);
export function isSensitiveBuiltin(key: string): boolean {
  const def = reportByKey(key);
  return !!def && SENSITIVE_CATEGORIES.has(def.category);
}
export function isSensitiveSaved(subject: string): boolean {
  return SENSITIVE_SUBJECTS.has(subject);
}

export function isValidEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
}

// Há algum destinatário de e-mail externo (não-usuário) na lista?
export function hasExternalEmail(recipients: ScheduleRecipient[]): boolean {
  return recipients.some((r) => r.type === "email");
}

// Papéis que podem agendar para outros e para e-mails externos (13.9). Os demais
// só agendam os próprios relatórios para si mesmos.
export const SCHEDULE_ADMIN_ROLES = new Set(["owner", "admin"]);
export function canScheduleForOthers(role: string): boolean {
  return SCHEDULE_ADMIN_ROLES.has(role);
}
