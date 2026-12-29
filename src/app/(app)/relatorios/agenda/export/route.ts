import { and, eq, gte, lte } from "drizzle-orm";
import { csvCell } from "@/lib/csv";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { appointments, users as usersTable } from "@/db/schema";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { saoPauloWallNow } from "@/lib/tz";
import { apptStatusLabel } from "@/lib/stages";
import type { ApptStatus } from "@/db/schema";

// CSV operacional da agenda (spec 13.4/13.0): auditado, honrando período e
// clínica. Médico exporta apenas a própria agenda.
const STATUSES: ApptStatus[] = ["scheduled", "pending_payment", "confirmed", "done", "canceled", "no_show"];

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "agenda.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "agenda.view", detail: "Tentou exportar o relatório de agenda sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const rangeP = url.searchParams.get("range") ?? undefined;
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, end } = rangeToDates(range);
  // appointments.startsAt é FLUTUANTE (parede SP como UTC); os limites de
  // rangeToDates são instantes UTC reais. Converte para o referencial de parede
  // antes de comparar, senão o período sai ~3h deslocado (mesma correção da página
  // do relatório de agenda). Os limites reais seguem corretos para colunas reais.
  const startF = start ? saoPauloWallNow(start) : null;
  const endF = saoPauloWallNow(end);

  const clinicFilter = user.clinicId ? null : clinicP || null;
  const conds = [tenantFilter(user, appointments.companyId, appointments.clinicId)];
  if (clinicFilter) conds.push(eq(appointments.clinicId, clinicFilter));
  if (startF) conds.push(gte(appointments.startsAt, startF));
  conds.push(lte(appointments.startsAt, endF));
  if (user.role === "doctor") conds.push(eq(appointments.doctorId, user.id));

  const rows = await db
    .select({ status: appointments.status, startsAt: appointments.startsAt, createdAt: appointments.createdAt, doctorId: appointments.doctorId })
    .from(appointments)
    .where(and(...conds));
  const docs = await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(eq(usersTable.companyId, user.companyId));
  const docName = (id: string | null) => (id ? docs.find((d) => d.id === id)?.name ?? "Profissional" : "Sem profissional");

  const total = rows.length;
  const byStatus: Record<string, number> = {};
  const perDoc = new Map<string, number>();
  let leadSum = 0, leadN = 0;
  for (const r of rows) {
    byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    // startsAt é FLUTUANTE e createdAt é instante REAL: converte createdAt para o
    // referencial de parede antes de subtrair (senão embute ~3h de offset de SP por
    // registro). Paridade com a tela do relatório (relatorios/agenda/page.tsx).
    const lead = (new Date(r.startsAt).getTime() - saoPauloWallNow(new Date(r.createdAt)).getTime()) / 86400000;
    if (lead >= 0) { leadSum += lead; leadN += 1; }
    const key = r.doctorId ?? "none";
    perDoc.set(key, (perDoc.get(key) ?? 0) + 1);
  }

  const lines: string[] = [["Seção", "Item", "Valor"].map(csvCell).join(";")];
  lines.push(["Período", rangeLabel(range), ""].map(csvCell).join(";"));
  lines.push(["Resumo", "Total de consultas", total].map(csvCell).join(";"));
  lines.push(["Resumo", "Tempo médio até a consulta (dias)", leadN > 0 ? (leadSum / leadN).toFixed(1) : "0"].map(csvCell).join(";"));
  STATUSES.forEach((st) => lines.push(["Por status", apptStatusLabel[st], byStatus[st] ?? 0].map(csvCell).join(";")));
  [...perDoc.entries()].sort((a, b) => b[1] - a[1]).forEach(([id, n]) => lines.push(["Por profissional", docName(id === "none" ? null : id), n].map(csvCell).join(";")));

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "agenda-operacao", detail: `Exportou o relatório de agenda (CSV, ${rangeLabel(range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="agenda.csv"' },
  });
}
