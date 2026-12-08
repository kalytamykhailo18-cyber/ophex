import { and, desc, eq, gte } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { db } from "@/db";
import { automationRuns, automations } from "@/db/schema";
import { runStatusLabel, triggerLabel } from "@/lib/automations";
import { failCodeLabel, rangeSince, isRunStatus } from "@/lib/automation-runs";

// CSV do histórico de execução de automações, auditado (spec 12.4). Restrito a
// quem tem automations.view (admin/gerente/dono ou concessão).
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "automations.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "automations.view", detail: "Tentou exportar o histórico de automações sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const autoId = url.searchParams.get("automation") ?? undefined;
  const statusP = url.searchParams.get("status") ?? undefined;
  const rangeP = url.searchParams.get("range") ?? undefined;

  const conds = [eq(automationRuns.companyId, user.companyId)];
  if (autoId) conds.push(eq(automationRuns.automationId, autoId));
  if (isRunStatus(statusP)) conds.push(eq(automationRuns.status, statusP));
  const since = rangeSince(rangeP);
  if (since) conds.push(gte(automationRuns.createdAt, since));

  const rows = await db
    .select({
      createdAt: automationRuns.createdAt,
      automationName: automations.name,
      contactLabel: automationRuns.contactLabel,
      trigger: automationRuns.trigger,
      status: automationRuns.status,
      failCode: automationRuns.failCode,
      reason: automationRuns.reason,
      position: automationRuns.position,
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(...conds))
    .orderBy(desc(automationRuns.createdAt));

  const csvCell = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["Data", "Automação", "Contato", "Gatilho", "Resultado", "Motivo da falha", "Detalhe", "Posição"];
  const lines = rows.map((r) =>
    [
      new Date(r.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }),
      r.automationName,
      r.contactLabel,
      r.trigger ? triggerLabel[r.trigger] : "",
      runStatusLabel[r.status],
      r.failCode ? failCodeLabel(r.failCode) : "",
      r.reason ?? "",
      r.position ?? "",
    ]
      .map(csvCell)
      .join(";"),
  );

  await logAudit(user, { action: "automation_run.export", targetType: "report", detail: `Exportou o histórico de automações (CSV, ${lines.length} linhas)` });

  const csv = "﻿" + [header.map(csvCell).join(";"), ...lines].join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="execucoes-automacoes.csv"' },
  });
}
