// §13.9 Entrega agendada e exportações — helpers puros (sem servidor): rótulos,
// cálculo da próxima execução, sensibilidade do relatório e validação de e-mail.
import type { ScheduleRecipient } from "@/db/schema";
import { reportByKey } from "@/lib/reports";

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

// Próxima execução: a próxima ocorrência a partir de agora, às 08:00 (fuso local
// do servidor, Brasília). Aproximação honesta — o disparo real é do agendador.
export function computeNextRun(freq: string, from: Date = new Date()): Date {
  const d = new Date(from);
  d.setHours(8, 0, 0, 0);
  switch (freq) {
    case "daily":
      d.setDate(d.getDate() + 1);
      break;
    case "monthly":
      d.setMonth(d.getMonth() + 1);
      break;
    case "weekly":
    default:
      d.setDate(d.getDate() + 7);
      break;
  }
  return d;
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
