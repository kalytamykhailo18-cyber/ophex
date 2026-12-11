import type { BusinessHours } from "@/db/schema";
import { dayHours } from "@/lib/clinic-profile";

const toMin = (hhmm: string): number => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

// Está dentro do horário comercial da clínica agora? Usa o fuso da clínica e o
// quadro de horários (com intervalo opcional). Sem quadro definido, cai no padrão
// de dayHours (seg-sex abre, fim de semana fechado).
export function isWithinBusinessHours(hours: BusinessHours | null | undefined, timezone: string, now: Date = new Date()): boolean {
  const tz = timezone || "America/Sao_Paulo";
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const wdShort = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hh = Number(parts.find((p) => p.type === "hour")?.value ?? "0") % 24;
  const mm = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const wd = WD[wdShort] ?? 1;

  const d = dayHours(hours, String(wd));
  if (d.closed) return false;
  const cur = hh * 60 + mm;
  if (cur < toMin(d.open) || cur >= toMin(d.close)) return false;
  if (d.breakStart && d.breakEnd && cur >= toMin(d.breakStart) && cur < toMin(d.breakEnd)) return false;
  return true;
}

// Próximo instante dentro do horário comercial a partir de `from`. Se já está
// dentro, devolve o próprio `from`. Usado pelo motor de automação (§2.5) para
// adiar o envio de lembretes para quando a clínica estiver aberta, em vez de
// mandar de madrugada. Avança em passos de 15 min por até 8 dias; sem nenhuma
// janela nesse período (clínica sempre fechada/sem quadro aberto), devolve
// `from` para não adiar indefinidamente.
export function nextBusinessOpening(hours: BusinessHours | null | undefined, timezone: string, from: Date = new Date()): Date {
  const tz = timezone || "America/Sao_Paulo";
  if (isWithinBusinessHours(hours, tz, from)) return from;
  const step = 15 * 60 * 1000;
  const limit = from.getTime() + 8 * 24 * 3600 * 1000;
  for (let t = from.getTime() + step; t <= limit; t += step) {
    const d = new Date(t);
    if (isWithinBusinessHours(hours, tz, d)) return d;
  }
  return from;
}
