import "server-only";
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { companies, integrations, automationRuns, platformMigrations, platformDataOps } from "@/db/schema";
import { healthLevel, STUCK_RUNNING_MINUTES, type HealthLevel, type MigrationState, type DataOpKind } from "@/lib/platform/ops";

export type IntegrationStatusCount = { status: string; n: number };
export type StuckJob = { id: string; companyName: string; contactLabel: string; summary: string; createdAt: Date };
export type IntegrationErrorRow = { companyName: string; key: string; detail: string | null; at: Date };

export type SystemHealth = {
  level: HealthLevel;
  integrationStatus: IntegrationStatusCount[];
  integrationErrors: number;
  stuckJobs: number;
  failedJobs: number;
  errorRows: IntegrationErrorRow[];
  stuckRows: StuckJob[];
};

function stuckCutoff(): Date {
  return new Date(Date.now() - STUCK_RUNNING_MINUTES * 60 * 1000);
}

export async function getSystemHealth(): Promise<SystemHealth> {
  const cutoff = stuckCutoff();
  const [statusRows, errRows, stuckRows, failedRow] = await Promise.all([
    db.select({ status: integrations.status, n: sql<number>`count(*)::int` }).from(integrations).groupBy(integrations.status),
    db
      .select({ companyName: companies.name, key: integrations.key, detail: integrations.statusDetail, at: integrations.updatedAt })
      .from(integrations)
      .innerJoin(companies, eq(companies.id, integrations.companyId))
      .where(eq(integrations.status, "error"))
      .orderBy(desc(integrations.updatedAt))
      .limit(50),
    db
      .select({ id: automationRuns.id, companyName: companies.name, contactLabel: automationRuns.contactLabel, summary: automationRuns.summary, createdAt: automationRuns.createdAt })
      .from(automationRuns)
      .innerJoin(companies, eq(companies.id, automationRuns.companyId))
      .where(and(eq(automationRuns.status, "running"), lt(automationRuns.createdAt, cutoff)))
      .orderBy(desc(automationRuns.createdAt))
      .limit(50),
    db.select({ n: sql<number>`count(*)::int` }).from(automationRuns).where(eq(automationRuns.status, "failed")),
  ]);

  const integrationStatus: IntegrationStatusCount[] = statusRows.map((r) => ({ status: r.status, n: r.n }));
  const integrationErrors = errRows.length;
  const stuckJobs = stuckRows.length;
  const failedJobs = failedRow[0]?.n ?? 0;

  return {
    level: healthLevel(integrationErrors, stuckJobs),
    integrationStatus,
    integrationErrors,
    stuckJobs,
    failedJobs,
    errorRows: errRows,
    stuckRows,
  };
}

// Prévia da operação "destravar execuções paradas": quantos jobs seriam afetados
// (somente leitura). A ação real passa por ops-actions, com motivo e auditoria.
export async function previewClearStuck(): Promise<{ count: number; sample: StuckJob[] }> {
  const cutoff = stuckCutoff();
  const rows = await db
    .select({ id: automationRuns.id, companyName: companies.name, contactLabel: automationRuns.contactLabel, summary: automationRuns.summary, createdAt: automationRuns.createdAt })
    .from(automationRuns)
    .innerJoin(companies, eq(companies.id, automationRuns.companyId))
    .where(and(eq(automationRuns.status, "running"), lt(automationRuns.createdAt, cutoff)))
    .orderBy(desc(automationRuns.createdAt));
  return { count: rows.length, sample: rows.slice(0, 10) };
}

export type MigrationRow = {
  id: string;
  name: string;
  description: string;
  state: MigrationState;
  progress: number;
  note: string | null;
  updatedAt: Date;
};

export async function listMigrations(): Promise<MigrationRow[]> {
  const rows = await db.select().from(platformMigrations).orderBy(desc(platformMigrations.updatedAt));
  return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, state: r.state, progress: r.progress, note: r.note, updatedAt: r.updatedAt }));
}

export type DataOpRow = {
  id: string;
  kind: DataOpKind;
  reason: string;
  operatorName: string;
  affectedCount: number;
  reverted: boolean;
  revertedAt: Date | null;
  createdAt: Date;
};

export async function listDataOps(): Promise<DataOpRow[]> {
  const rows = await db.select().from(platformDataOps).orderBy(desc(platformDataOps.createdAt)).limit(30);
  return rows.map((r) => ({ id: r.id, kind: r.kind as DataOpKind, reason: r.reason, operatorName: r.operatorName, affectedCount: r.affectedCount, reverted: r.reverted, revertedAt: r.revertedAt, createdAt: r.createdAt }));
}
