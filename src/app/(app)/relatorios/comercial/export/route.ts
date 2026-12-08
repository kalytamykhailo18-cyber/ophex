import { and, eq, gte, isNull } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { patients } from "@/db/schema";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { STAGE_ORDER, stageLabel, type Stage } from "@/lib/stages";

// CSV do funil comercial (spec 13.2/13.0): exportação permissionada e auditada,
// honrando o período e o vínculo de clínica. Restrito a crm.view.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "crm.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "crm.view", detail: "Tentou exportar o relatório comercial sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const rangeP = url.searchParams.get("range") ?? undefined;
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start } = rangeToDates(range);

  const clinicFilter = user.clinicId ? null : clinicP || null;
  const conds = [tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt)];
  if (clinicFilter) conds.push(eq(patients.clinicId, clinicFilter));
  if (start) conds.push(gte(patients.createdAt, start));

  const rows = await db.select({ stage: patients.stage, source: patients.source }).from(patients).where(and(...conds));

  const byStage: Record<Stage, number> = { lead: 0, contacted: 0, scheduled: 0, attended: 0, follow_up: 0 };
  const bySource = new Map<string, number>();
  for (const r of rows) {
    byStage[r.stage as Stage] += 1;
    const src = (r.source && r.source.trim()) || "Sem origem";
    bySource.set(src, (bySource.get(src) ?? 0) + 1);
  }
  const reached = STAGE_ORDER.map((_, i) => STAGE_ORDER.slice(i).reduce((s, st) => s + byStage[st], 0));

  const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines: string[] = [];
  lines.push(["Seção", "Item", "Valor"].map(csvCell).join(";"));
  lines.push(["Período", rangeLabel(range), ""].map(csvCell).join(";"));
  STAGE_ORDER.forEach((st, i) => lines.push(["Funil (alcançou a etapa)", stageLabel[st], reached[i]].map(csvCell).join(";")));
  [...bySource.entries()].sort((a, b) => b[1] - a[1]).forEach(([src, n]) => lines.push(["Leads por origem", src, n].map(csvCell).join(";")));

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "comercial-funil", detail: `Exportou o funil comercial (CSV, ${rangeLabel(range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="funil-comercial.csv"' },
  });
}
