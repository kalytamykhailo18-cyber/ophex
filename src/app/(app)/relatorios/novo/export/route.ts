import { getCurrentUser } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { canBuild, normalizeConfig, subjectByKey } from "@/lib/report-builder";
import { runReport } from "@/lib/report-builder-server";
import { rangeLabel } from "@/lib/reports";
import { brl } from "@/lib/format";

// CSV de um relatório montado no construtor (spec 13.8): auditado, sempre no escopo
// de quem exporta. Só papéis de gestão (que constroem) exportam.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!canBuild(user.role)) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "report.build", detail: "Tentou exportar um relatório do construtor sem ser gestão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const filter = url.searchParams.get("filter") ?? "";
  const [ff, fv] = filter.includes(":") ? filter.split(":") : [null, null];
  const config = normalizeConfig(
    {
      subject: url.searchParams.get("subject") ?? undefined,
      metric: url.searchParams.get("metric") ?? undefined,
      groupBy: url.searchParams.get("group") || null,
      range: url.searchParams.get("range") ?? undefined,
      viz: (url.searchParams.get("viz") as "table" | "bar") ?? undefined,
      filterField: ff,
      filterValue: fv,
    },
    user.capabilities,
  );
  if (!config) return new Response("Configuração inválida ou sem permissão.", { status: 400 });

  const subject = subjectByKey(config.subject)!;
  const result = await runReport(user, config);
  if (!result.ok) return new Response("Não foi possível montar o relatório.", { status: 400 });

  const fmt = (n: number) => (result.currency ? brl(n) : String(n));
  const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines: string[] = [];
  lines.push([`${subject.label} — ${result.metricLabel}`, rangeLabel(config.range)].map(csvCell).join(";"));
  lines.push([result.groupLabel ?? "Total", result.metricLabel].map(csvCell).join(";"));
  if (result.groupLabel) {
    for (const r of result.rows) lines.push([r.label, fmt(r.value)].map(csvCell).join(";"));
  }
  lines.push(["Total", fmt(result.total)].map(csvCell).join(";"));

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: `construtor:${config.subject}`, detail: `Exportou um relatório do construtor (${subject.label}, ${rangeLabel(config.range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="relatorio.csv"' },
  });
}
