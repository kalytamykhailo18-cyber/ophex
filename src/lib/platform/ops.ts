// §15.7 Saúde da plataforma e operações de dados — regras puras. Sem acesso a
// banco; serve o back-office de engenharia. Monitoramento (integrações, fila de
// jobs), estado de migrações (pausar/retomar) e operações de dados guardadas
// (prévia, motivo obrigatório, auditadas e reversíveis onde dá).

export type HealthLevel = "ok" | "warn" | "down";
export const HEALTH_LEVEL_LABEL: Record<HealthLevel, string> = {
  ok: "Operacional",
  warn: "Atenção",
  down: "Degradado",
};
export const HEALTH_LEVEL_BADGE: Record<HealthLevel, string> = {
  ok: "badge-success",
  warn: "badge-warn",
  down: "badge-danger",
};

// Minutos a partir dos quais um job "em execução" é considerado travado.
export const STUCK_RUNNING_MINUTES = 30;

// Saúde geral derivada dos sinais: erros de integração e jobs travados derrubam
// para "atenção"; volume alto de qualquer um deles para "degradado".
export function healthLevel(integrationErrors: number, stuckJobs: number): HealthLevel {
  if (integrationErrors >= 5 || stuckJobs >= 5) return "down";
  if (integrationErrors > 0 || stuckJobs > 0) return "warn";
  return "ok";
}

export const INTEGRATION_STATUS_LABEL: Record<string, string> = {
  not_connected: "Não conectada",
  pending: "Pendente",
  connected: "Conectada",
  error: "Com erro",
};
export const INTEGRATION_STATUS_BADGE: Record<string, string> = {
  not_connected: "badge-muted",
  pending: "badge-warn",
  connected: "badge-success",
  error: "badge-danger",
};

export type MigrationState = "pending" | "running" | "paused" | "done" | "failed";
export const MIGRATION_STATE_LABEL: Record<MigrationState, string> = {
  pending: "Na fila",
  running: "Em andamento",
  paused: "Pausada",
  done: "Concluída",
  failed: "Falhou",
};
export const MIGRATION_STATE_BADGE: Record<MigrationState, string> = {
  pending: "badge-muted",
  running: "badge-info",
  paused: "badge-warn",
  done: "badge-success",
  failed: "badge-danger",
};
export function canPauseMigration(state: MigrationState): boolean {
  return state === "running";
}
export function canResumeMigration(state: MigrationState): boolean {
  return state === "paused";
}
export function clampProgress(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.trunc(n)));
}

// Operações de dados guardadas. Por ora: destravar jobs parados (reverte o
// status anterior, então é reversível). O catálogo cresce conforme a necessidade.
export type DataOpKind = "clear_stuck";
export const DATA_OP_LABEL: Record<DataOpKind, string> = {
  clear_stuck: "Destravar execuções paradas",
};
export const DATA_OP_KINDS: DataOpKind[] = ["clear_stuck"];
export function isDataOpKind(v: string): v is DataOpKind {
  return (DATA_OP_KINDS as string[]).includes(v);
}

export type OpSnapshotItem = { id: string; prevStatus: string };
