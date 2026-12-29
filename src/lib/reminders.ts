// §12.3 Lembretes — helpers puros (sem efeito de servidor). Metadados dos tipos
// de lembrete, rótulos de horário/canal, placeholders e a renderização de
// pré-visualização do modelo. Nada aqui lê banco.
import type { ReminderType, ReminderChannel } from "@/db/schema";

export const REMINDER_TYPES: {
  key: ReminderType;
  label: string;
  hint: string;
  defaultOffsets: number[]; // horas antes
  allowsMultiple: boolean;
  defaultTemplate: string;
}[] = [
  {
    key: "appointment",
    label: "Lembrete de consulta",
    hint: "Antes da consulta. Pode ter mais de um horário (ex.: 24h e 2h antes).",
    defaultOffsets: [24, 2],
    allowsMultiple: true,
    defaultTemplate: "Olá {paciente}! Lembrete da sua consulta em {data} às {hora} com {profissional}. Responda SIM para confirmar.",
  },
  {
    key: "return",
    label: "Aviso de retorno",
    hint: "Quando o retorno/acompanhamento está próximo do prazo.",
    defaultOffsets: [720], // 30 dias
    allowsMultiple: false,
    defaultTemplate: "Olá {paciente}! Está na hora do seu retorno na {clinica}. Quer agendar?",
  },
  {
    key: "birthday",
    label: "Aniversário",
    hint: "No dia do aniversário do contato.",
    defaultOffsets: [0],
    allowsMultiple: false,
    defaultTemplate: "Feliz aniversário, {paciente}! Toda a equipe da {clinica} deseja um ótimo dia.",
  },
];
export const typeByKey = Object.fromEntries(REMINDER_TYPES.map((t) => [t.key, t])) as Record<ReminderType, (typeof REMINDER_TYPES)[number]>;
export const reminderTypeLabel = (t: string) => typeByKey[t as ReminderType]?.label ?? t;

export const CHANNELS: { key: ReminderChannel; label: string }[] = [
  { key: "whatsapp", label: "WhatsApp" },
  { key: "sms", label: "SMS" },
  { key: "email", label: "E-mail" },
];
export const channelLabel: Record<ReminderChannel, string> = { whatsapp: "WhatsApp", sms: "SMS", email: "E-mail" };

// "24h antes", "2h antes", "30 dias antes", "no dia".
export function offsetLabel(hours: number): string {
  if (hours <= 0) return "no dia";
  if (hours % 24 === 0) {
    const d = hours / 24;
    return `${d} ${d === 1 ? "dia" : "dias"} antes`;
  }
  return `${hours}h antes`;
}
export function offsetsLabel(offsets: number[]): string {
  if (!offsets || offsets.length === 0) return "sem horário definido";
  return [...offsets].sort((a, b) => b - a).map(offsetLabel).join(" e ");
}

// Interpreta uma entrada de horários conforme o tipo: consulta em horas ("24,2"),
// retorno em dias ("30"); aniversário é sempre no dia.
export function parseOffsets(type: ReminderType, raw: string): number[] {
  if (type === "birthday") return [0];
  const nums = raw
    .split(/[,;\s]+/)
    .map((s) => parseInt(s, 10))
    .filter((n) => Number.isFinite(n) && n > 0);
  const hours = type === "return" ? nums.map((d) => d * 24) : nums;
  const uniq = [...new Set(hours)].sort((a, b) => b - a);
  return uniq;
}
// Valor para o campo de edição (consulta em horas; retorno em dias).
export function offsetsToInput(type: ReminderType, offsets: number[]): string {
  if (type === "birthday") return "";
  const vals = type === "return" ? offsets.map((h) => Math.round(h / 24)) : offsets;
  return [...vals].sort((a, b) => b - a).join(", ");
}

export const PLACEHOLDERS: { token: string; label: string }[] = [
  { token: "paciente", label: "nome do paciente" },
  { token: "data", label: "data da consulta" },
  { token: "hora", label: "horário" },
  { token: "profissional", label: "profissional" },
  { token: "clinica", label: "nome da clínica" },
  { token: "servico", label: "serviço" },
];
export const SAMPLE: Record<string, string> = {
  paciente: "Marina Souza",
  data: "12/12",
  hora: "10:00",
  profissional: "Dr. Ricardo Alves",
  clinica: "Clínica Demo",
  servico: "Consulta ortopédica",
};

// Substitui {token} pelos valores de amostra para a pré-visualização.
export function renderTemplate(template: string, sample: Record<string, string> = SAMPLE): string {
  // Object.hasOwn, não `sample[k] ?? m`: acesso direto a chave herdada de
  // Object.prototype (toString/constructor/valueOf) devolve a função, não nullish,
  // então {toString} na pré-visualização mostraria o código da função em vez do
  // token literal. Só chave PRÓPRIA é token conhecido.
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (Object.hasOwn(sample, k) ? sample[k] : m));
}

export function isReminderType(v: string | undefined): v is ReminderType {
  return v === "appointment" || v === "return" || v === "birthday";
}
export function isChannel(v: string | undefined): v is ReminderChannel {
  return v === "whatsapp" || v === "sms" || v === "email";
}
