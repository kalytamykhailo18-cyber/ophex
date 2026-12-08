// §13.9 Servidor (NÃO "use server"): monta as opções de relatório que o usuário
// pode agendar, lista os agendamentos e as exportações recentes (da auditoria).
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { reportSchedules, auditLogs, users as usersTable } from "@/db/schema";
import { visibleReports } from "@/lib/reports";
import { listSavedReports } from "@/lib/report-builder-server";
import { isSensitiveBuiltin, isSensitiveSaved, canScheduleForOthers } from "@/lib/report-schedules";
import type { ReportSchedule } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export type ReportOption = { kind: "builtin" | "saved"; ref: string; label: string; sensitive: boolean };

export async function reportOptionsFor(user: CurrentUser): Promise<ReportOption[]> {
  const builtin: ReportOption[] = visibleReports(user.capabilities as string[], user.role)
    .filter((r) => r.available)
    .map((r) => ({ kind: "builtin", ref: r.key, label: r.title, sensitive: isSensitiveBuiltin(r.key) }));
  const saved = await listSavedReports(user);
  const savedOpts: ReportOption[] = saved.map((s) => ({ kind: "saved", ref: s.id, label: s.name, sensitive: isSensitiveSaved(s.subject) }));
  return [...builtin, ...savedOpts];
}

export function findOption(options: ReportOption[], kind: string, ref: string): ReportOption | undefined {
  return options.find((o) => o.kind === kind && o.ref === ref);
}

// Agendamentos visíveis: dono/admin veem todos da empresa; os demais, só os que
// criaram (13.9).
export async function listSchedules(user: CurrentUser): Promise<ReportSchedule[]> {
  const conds = [eq(reportSchedules.companyId, user.companyId)];
  if (!canScheduleForOthers(user.role)) conds.push(eq(reportSchedules.createdBy, user.id));
  return db.select().from(reportSchedules).where(and(...conds)).orderBy(desc(reportSchedules.createdAt));
}

// Central de exportações: exportações recentes (da trilha de auditoria). Dono/admin
// veem as da empresa; os demais, as próprias.
export async function recentExports(user: CurrentUser) {
  const conds = [eq(auditLogs.companyId, user.companyId), inArray(auditLogs.action, ["report.export", "clinical.report.export"])];
  if (!canScheduleForOthers(user.role)) conds.push(eq(auditLogs.actorId, user.id));
  return db
    .select({ id: auditLogs.id, actorName: auditLogs.actorName, action: auditLogs.action, targetLabel: auditLogs.targetLabel, detail: auditLogs.detail, createdAt: auditLogs.createdAt })
    .from(auditLogs)
    .where(and(...conds))
    .orderBy(desc(auditLogs.createdAt))
    .limit(25);
}

// Usuários da empresa para o seletor de destinatários (ativos).
export async function companyUsers(user: CurrentUser) {
  return db
    .select({ id: usersTable.id, name: usersTable.name, email: usersTable.email })
    .from(usersTable)
    .where(and(eq(usersTable.companyId, user.companyId), eq(usersTable.active, true)));
}
