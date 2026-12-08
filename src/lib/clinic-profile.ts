// §14.1 Perfil e identidade da clínica — helpers puros (sem servidor): dias da
// semana, horário padrão, opções de fuso/idioma e validações em linguagem clara.
import type { BusinessHours, DayHours } from "@/db/schema";

// 0 = domingo .. 6 = sábado (ordem de exibição começa na segunda, mais natural
// para a clínica).
export const WEEKDAYS: { key: string; label: string; short: string }[] = [
  { key: "1", label: "Segunda-feira", short: "Seg" },
  { key: "2", label: "Terça-feira", short: "Ter" },
  { key: "3", label: "Quarta-feira", short: "Qua" },
  { key: "4", label: "Quinta-feira", short: "Qui" },
  { key: "5", label: "Sexta-feira", short: "Sex" },
  { key: "6", label: "Sábado", short: "Sáb" },
  { key: "0", label: "Domingo", short: "Dom" },
];

export const TIMEZONES: { value: string; label: string }[] = [
  { value: "America/Sao_Paulo", label: "Brasília (GMT-3)" },
  { value: "America/Manaus", label: "Manaus (GMT-4)" },
  { value: "America/Rio_Branco", label: "Rio Branco (GMT-5)" },
  { value: "America/Noronha", label: "Fernando de Noronha (GMT-2)" },
];
export const LANGUAGES: { value: string; label: string }[] = [
  { value: "pt-BR", label: "Português (Brasil)" },
  { value: "es", label: "Espanhol" },
  { value: "en", label: "Inglês" },
];
export const tzLabel = (v: string) => TIMEZONES.find((t) => t.value === v)?.label ?? v;
export const langLabel = (v: string) => LANGUAGES.find((l) => l.value === v)?.label ?? v;

// Horário padrão: seg-sex 08:00-18:00, fim de semana fechado.
export function defaultBusinessHours(): BusinessHours {
  const h: BusinessHours = {};
  for (const d of WEEKDAYS) {
    const weekend = d.key === "0" || d.key === "6";
    h[d.key] = { closed: weekend, open: "08:00", close: "18:00" };
  }
  return h;
}

export function dayHours(hours: BusinessHours | null | undefined, key: string): DayHours {
  return hours?.[key] ?? { closed: key === "0" || key === "6", open: "08:00", close: "18:00" };
}

// "HH:MM" válido (00:00–23:59)?
export function isTime(s: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

// Cor de marca: hexadecimal #RGB ou #RRGGBB.
export function isHexColor(s: string): boolean {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s);
}

// URL de logotipo aceitável (http/https e com cara de imagem). O upload com
// recorte chega junto do armazenamento de arquivos; por ora, uma URL pública.
export function isLogoUrl(s: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(s)) return false;
  return /\.(png|jpe?g|svg|webp|gif)(\?\S*)?$/i.test(s);
}

// Uma regra de horário é válida quando, aberta, abre antes de fechar e o intervalo
// (se houver) cabe dentro do expediente. Devolve a razão quando inválida.
export function validateDay(d: DayHours): string | null {
  if (d.closed) return null;
  if (!isTime(d.open) || !isTime(d.close)) return "horário em formato inválido";
  if (d.open >= d.close) return "o horário de abertura precisa ser antes do fechamento";
  if (d.breakStart || d.breakEnd) {
    if (!isTime(d.breakStart ?? "") || !isTime(d.breakEnd ?? "")) return "intervalo em formato inválido";
    if (d.breakStart! >= d.breakEnd!) return "o início do intervalo precisa ser antes do fim";
    if (d.breakStart! < d.open || d.breakEnd! > d.close) return "o intervalo precisa caber dentro do expediente";
  }
  return null;
}

// Resumo legível do expediente de um dia.
export function dayHoursSummary(d: DayHours): string {
  if (d.closed) return "Fechado";
  const base = `${d.open}–${d.close}`;
  return d.breakStart && d.breakEnd ? `${base} (intervalo ${d.breakStart}–${d.breakEnd})` : base;
}
