// Matemática de datas pura (só Intl), isomórfica (serve no servidor e no cliente);
// por isso NÃO é server-only — módulos puros compartilhados (ex. reports.ts) a usam.
// Fuso de negócio da clínica (Brasília). O processo do servidor pode rodar em
// UTC (este VPS roda), então qualquer fronteira de "mês/dia corrente" calculada
// com o fuso do servidor fica defasada ~3h perto da virada. Estas funções
// derivam a fronteira SEMPRE no fuso da clínica, como instante UTC, sem depender
// do fuso do processo e robustas a horário de verão.
export const SP_TZ = "America/Sao_Paulo";

// Quantos minutos Brasília está à frente do UTC no instante dado.
export function spOffsetMinutes(at: Date): number {
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: SP_TZ,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(at);
  const g: Record<string, number> = {};
  for (const part of p) if (part.type !== "literal") g[part.type] = Number(part.value);
  const asUtc = Date.UTC(g.year, g.month - 1, g.day, g.hour === 24 ? 0 : g.hour, g.minute, g.second);
  return (asUtc - at.getTime()) / 60000;
}

// "Agora" NO referencial de PAREDE da clínica (Brasília): um Date cujos campos
// UTC são a hora de parede corrente de SP. É o valor com que se deve comparar
// colunas FLUTUANTES (parede gravada como UTC — appointments.startsAt e os slots
// da agenda são 14:00 SP == 14:00Z). Comparar essas colunas com Date.now()/
// new Date() (instante UTC real) adianta o corte "futuro/passado" em ~3h (o
// offset de SP) e, com isso, some com consultas do MESMO dia (faixa da manhã) em
// listas de "próxima consulta", reatribuição de profissional, fila de espera etc.
// Robusto a horário de verão via spOffsetMinutes. É o mesmo cálculo que engine.ts/
// copilot.ts já faziam inline como nowFloat, aqui centralizado como fonte única.
export function saoPauloWallNow(d = new Date()): Date {
  return new Date(d.getTime() + spOffsetMinutes(d) * 60000);
}

// Início do mês corrente (no fuso da clínica), como instante UTC. Use para contar
// "o que caiu neste mês" de forma consistente com o painel financeiro
// (reports-server, ymInSaoPaulo) e o dashboard — não com o mês do fuso do servidor.
export function saoPauloMonthStart(d = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SP_TZ, year: "numeric", month: "2-digit" }).formatToParts(d);
  const y = Number(parts.find((p) => p.type === "year")!.value);
  const m = Number(parts.find((p) => p.type === "month")!.value);
  const utcGuess = Date.UTC(y, m - 1, 1, 0, 0, 0);
  return new Date(utcGuess - spOffsetMinutes(new Date(utcGuess)) * 60000);
}

// Início do dia (no fuso da clínica) do instante dado, como instante UTC. Para
// janelas "hoje"/"últimos N dias" baterem com a meia-noite de Brasília, não a do servidor.
export function saoPauloDayStart(d = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SP_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const y = Number(parts.find((p) => p.type === "year")!.value);
  const m = Number(parts.find((p) => p.type === "month")!.value);
  const day = Number(parts.find((p) => p.type === "day")!.value);
  const utcGuess = Date.UTC(y, m - 1, day, 0, 0, 0);
  return new Date(utcGuess - spOffsetMinutes(new Date(utcGuess)) * 60000);
}

// Data-calendário (no fuso da clínica) do instante dado, como meia-noite UTC dessa
// data (ex. um instante que é 25/12 em SP -> 2026-12-25T00:00:00Z). Para comparar
// com colunas `date` (que chegam como meia-noite UTC da data-calendário) sem a
// defasagem do fuso do servidor.
export function saoPauloCalendarDateUtc(d = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SP_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d);
  const y = Number(parts.find((p) => p.type === "year")!.value);
  const m = Number(parts.find((p) => p.type === "month")!.value);
  const day = Number(parts.find((p) => p.type === "day")!.value);
  return new Date(Date.UTC(y, m - 1, day, 0, 0, 0));
}

// Interpreta uma string de <input type="datetime-local"> ("YYYY-MM-DDTHH:MM",
// sem fuso) como horário de PAREDE da clínica (Brasília) e devolve o instante UTC
// real. Sem isto, new Date(str) no servidor (que roda em UTC) trata "14:00" como
// 14:00Z = 11:00 BRT, e um agendamento sairia 3h antes do pretendido. Parseia os
// componentes com Date.UTC (robusto ao fuso do processo) e desconta o offset de
// SP. Retorna null em formato inválido.
export function parseSaoPauloLocal(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, se] = m;
  const asUtc = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), se ? Number(se) : 0);
  const inst = new Date(asUtc - spOffsetMinutes(new Date(asUtc)) * 60000);
  return Number.isNaN(inst.getTime()) ? null : inst;
}

// Início do ano corrente (no fuso da clínica), como instante UTC. Mesma lógica do
// mês, para "Ano atual" dos relatórios casar com a fronteira SP, não a do servidor.
export function saoPauloYearStart(d = new Date()): Date {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: SP_TZ, year: "numeric" }).formatToParts(d);
  const y = Number(parts.find((p) => p.type === "year")!.value);
  const utcGuess = Date.UTC(y, 0, 1, 0, 0, 0);
  return new Date(utcGuess - spOffsetMinutes(new Date(utcGuess)) * 60000);
}
