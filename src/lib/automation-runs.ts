// §12.4 Histórico e logs de execução — helpers puros (sem efeito de servidor).
// Catálogo de motivos de falha (espelhando a caixa de entrada), rótulos de
// resultado por passo, regras de retry limitado/escalada e detecção de surto.
import type { AutomationFailCode, RunStep, AutomationRunStatus } from "@/db/schema";

// Motivo de falha → texto e correção. É o MESMO vocabulário da caixa de entrada
// (spec 12.4): o mesmo problema mostra a mesma explicação e a mesma correção.
// retryable: reprocessar mais tarde pode resolver sem ação humana.
export const FAIL_CODES: Record<AutomationFailCode, { label: string; fix: string; retryable: boolean }> = {
  opted_out: {
    label: "O contato pediu para não receber mensagens",
    fix: "Respeite a saída. Para voltar a falar, o próprio contato precisa pedir.",
    retryable: false,
  },
  window_closed: {
    label: "Fora da janela de 24h do WhatsApp",
    fix: "Use um modelo aprovado ou aguarde o contato responder para reabrir a janela.",
    retryable: true,
  },
  invalid_number: {
    label: "Número inválido ou sem WhatsApp",
    fix: "Corrija o número na ficha do contato ou troque o canal (SMS/e-mail).",
    retryable: false,
  },
  no_template: {
    label: "Nenhum modelo aprovado se aplica",
    fix: "Cadastre e aprove um modelo para este caso, depois reprocesse.",
    retryable: true,
  },
  plan_blocked: {
    label: "Passo não incluído no plano atual",
    fix: "Atualize o plano para liberar este passo ou remova-o do fluxo.",
    retryable: false,
  },
  other: {
    label: "Falha temporária",
    fix: "Tente reprocessar. Se persistir, a clínica é avisada.",
    retryable: true,
  },
};
export const failCodeLabel = (c: AutomationFailCode | null | undefined) => (c ? FAIL_CODES[c].label : "Falha");
export const failCodeFix = (c: AutomationFailCode | null | undefined) => (c ? FAIL_CODES[c].fix : "");
export const isRetryableCode = (c: AutomationFailCode | null | undefined) => !!c && FAIL_CODES[c].retryable;

// Resultado de cada passo, em linguagem simples + cor.
export const RUN_STEP_RESULT: Record<RunStep["result"], { label: string; badge: string }> = {
  sent: { label: "Enviado", badge: "bg-emerald-100 text-emerald-800" },
  created: { label: "Criado", badge: "bg-emerald-100 text-emerald-800" },
  moved: { label: "Movido", badge: "bg-emerald-100 text-emerald-800" },
  tagged: { label: "Etiquetado", badge: "bg-emerald-100 text-emerald-800" },
  skipped: { label: "Pulado", badge: "bg-zinc-100 text-zinc-700" },
  held: { label: "Segurado", badge: "bg-amber-100 text-amber-800" },
  waiting: { label: "Aguardando", badge: "bg-amber-100 text-amber-800" },
  failed: { label: "Falhou", badge: "bg-red-100 text-red-800" },
};

// Retry limitado e escalada (spec 12.4): nunca entra em laço. Depois de
// MAX_RETRIES o passo escala para um aviso humano em vez de tentar de novo.
export const MAX_RETRIES = 3;

export type RunLike = {
  status: AutomationRunStatus;
  failCode: AutomationFailCode | null;
  retryCount: number;
  escalated: boolean;
};

// Só reprocessa quando é seguro: falhou, o motivo é reprocessável, ainda há
// tentativas e não escalou. opted_out/número inválido/plano exigem correção
// humana e nunca são reprocessados automaticamente.
export function canRetryRun(r: RunLike): boolean {
  return r.status === "failed" && isRetryableCode(r.failCode) && r.retryCount < MAX_RETRIES && !r.escalated;
}
// Mensagem sobre o estado de retry daquela execução.
export function retryGuidance(r: RunLike): string {
  if (r.status !== "failed") return "";
  if (!isRetryableCode(r.failCode)) return "Este motivo precisa de correção manual; não há reprocessamento automático.";
  if (r.escalated || r.retryCount >= MAX_RETRIES) return `Limite de ${MAX_RETRIES} tentativas atingido. Escalado para a equipe em vez de repetir.`;
  return `Tentativa ${r.retryCount} de ${MAX_RETRIES}. Reprocessar é seguro para este motivo.`;
}

// Detecção de surto de falhas (spec 12.4): a partir de SURGE_THRESHOLD falhas na
// janela, destaca (e, opcionalmente, alerta) em vez de deixar passar.
export const SURGE_THRESHOLD = 3;
export const SURGE_WINDOW_HOURS = 24;
export function detectSurge(
  runs: { status: AutomationRunStatus; failCode: AutomationFailCode | null; createdAt: Date | string }[],
  now: Date = new Date(),
): { count: number; alert: boolean; topCode: AutomationFailCode | null } {
  const since = now.getTime() - SURGE_WINDOW_HOURS * 3600 * 1000;
  const fails = runs.filter((r) => r.status === "failed" && new Date(r.createdAt).getTime() >= since);
  const byCode = new Map<AutomationFailCode, number>();
  for (const f of fails) if (f.failCode) byCode.set(f.failCode, (byCode.get(f.failCode) ?? 0) + 1);
  let topCode: AutomationFailCode | null = null;
  let top = 0;
  for (const [c, n] of byCode) if (n > top) { top = n; topCode = c; }
  return { count: fails.length, alert: fails.length >= SURGE_THRESHOLD, topCode };
}

// Filtros de status para o log (inclui "em andamento").
export const RUN_STATUS_FILTERS: { key: string; label: string }[] = [
  { key: "", label: "Todas" },
  { key: "running", label: "Em andamento" },
  { key: "success", label: "Concluídas" },
  { key: "failed", label: "Com falha" },
  { key: "skipped", label: "Puladas" },
];

// Janelas de data simples para o filtro.
export const DATE_RANGES: { key: string; label: string; hours: number | null }[] = [
  { key: "", label: "Todo o período", hours: null },
  { key: "24h", label: "Últimas 24h", hours: 24 },
  { key: "7d", label: "Últimos 7 dias", hours: 24 * 7 },
  { key: "30d", label: "Últimos 30 dias", hours: 24 * 30 },
];
export function rangeSince(key: string | undefined, now: Date = new Date()): Date | null {
  const r = DATE_RANGES.find((d) => d.key === key);
  if (!r || r.hours == null) return null;
  return new Date(now.getTime() - r.hours * 3600 * 1000);
}

export const isRunStatus = (v: string | undefined): v is AutomationRunStatus =>
  v === "success" || v === "failed" || v === "skipped" || v === "running";

export function fmtDuration(ms: number | null): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  return `${m} min`;
}
