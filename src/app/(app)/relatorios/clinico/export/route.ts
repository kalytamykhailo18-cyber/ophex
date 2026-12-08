import { and, eq, gte, lte } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { encounters, procedures, procedureMaterials, examRequests } from "@/db/schema";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { isClinicalRole } from "@/lib/referrals";

// CSV de indicadores clínicos (spec 13.7/13.0): só contagens e taxas, nunca texto
// clínico. A exportação do detalhe clínico é um acesso à parte e auditado — só
// papéis com acesso clínico (médico/admin/dono); a gestão não-clínica não exporta.
const inRange = (d: Date | string | null, start: Date | null, end: Date) => {
  if (!d) return false;
  const t = new Date(d);
  return (!start || t >= start) && t <= end;
};

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "patients.view") || !isClinicalRole(user.role)) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "clinical.export", detail: "Tentou exportar indicadores clínicos sem acesso clínico." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const rangeP = url.searchParams.get("range") ?? undefined;
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  const profP = url.searchParams.get("prof") ?? undefined;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, end } = rangeToDates(range);
  const clinicFilter = user.clinicId ? null : clinicP || null;
  const profFilter = user.role === "doctor" ? user.id : profP || null;

  const encConds = [tenantFilter(user, encounters.companyId, encounters.clinicId)];
  if (clinicFilter) encConds.push(eq(encounters.clinicId, clinicFilter));
  if (profFilter) encConds.push(eq(encounters.doctorId, profFilter));
  const encRows = await db.select({ patientId: encounters.patientId, status: encounters.status, happenedAt: encounters.happenedAt, signedAt: encounters.signedAt, createdAt: encounters.createdAt }).from(encounters).where(and(...encConds));

  const signed = encRows.filter((e) => e.status === "signed" && inRange(e.signedAt, start, end));
  const pending = encRows.filter((e) => e.status === "draft").length;
  let finSum = 0, finN = 0;
  for (const e of signed) if (e.signedAt && e.createdAt) { const h = (new Date(e.signedAt).getTime() - new Date(e.createdAt).getTime()) / 3600000; if (h >= 0) { finSum += h; finN += 1; } }
  const firstVisit = new Map<string, number>();
  for (const e of encRows) { const t = new Date(e.happenedAt).getTime(); const c = firstVisit.get(e.patientId); if (c === undefined || t < c) firstVisit.set(e.patientId, t); }
  const returns = signed.filter((e) => (firstVisit.get(e.patientId) ?? 0) < new Date(e.happenedAt).getTime()).length;

  const procConds = [tenantFilter(user, procedures.companyId, procedures.clinicId), lte(procedures.performedAt, end)];
  if (start) procConds.push(gte(procedures.performedAt, start));
  if (clinicFilter) procConds.push(eq(procedures.clinicId, clinicFilter));
  if (profFilter) procConds.push(eq(procedures.performedBy, profFilter));
  const procRows = await db.select({ name: procedures.name }).from(procedures).where(and(...procConds));
  const procByName = new Map<string, number>();
  for (const p of procRows) procByName.set(p.name, (procByName.get(p.name) ?? 0) + 1);

  const examConds = [tenantFilter(user, examRequests.companyId, examRequests.clinicId)];
  if (clinicFilter) examConds.push(eq(examRequests.clinicId, clinicFilter));
  if (profFilter) examConds.push(eq(examRequests.doctorId, profFilter));
  const examRows = await db.select({ status: examRequests.status, createdAt: examRequests.createdAt, reviewedAt: examRequests.reviewedAt }).from(examRequests).where(and(...examConds));
  const examRequested = examRows.filter((x) => inRange(x.createdAt, start, end)).length;
  const examReviewed = examRows.filter((x) => inRange(x.reviewedAt, start, end)).length;
  const examAwaiting = examRows.filter((x) => x.status === "result_received" && !x.reviewedAt).length;

  const matConds = [tenantFilter(user, procedures.companyId, procedures.clinicId), lte(procedures.performedAt, end)];
  if (start) matConds.push(gte(procedures.performedAt, start));
  if (clinicFilter) matConds.push(eq(procedures.clinicId, clinicFilter));
  if (profFilter) matConds.push(eq(procedures.performedBy, profFilter));
  const matRows = await db.select({ name: procedureMaterials.name, quantity: procedureMaterials.quantity }).from(procedureMaterials).innerJoin(procedures, eq(procedureMaterials.procedureId, procedures.id)).where(and(...matConds));
  const matByName = new Map<string, number>();
  for (const m of matRows) matByName.set(m.name, (matByName.get(m.name) ?? 0) + m.quantity);

  const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
  const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines: string[] = [["Seção", "Item", "Valor"].map(csvCell).join(";")];
  lines.push(["Período", rangeLabel(range), ""].map(csvCell).join(";"));
  lines.push(["Atendimentos", "Assinados no período", signed.length].map(csvCell).join(";"));
  lines.push(["Atendimentos", "Aguardando assinatura (agora)", pending].map(csvCell).join(";"));
  lines.push(["Atendimentos", "Tempo médio para assinar (horas)", finN > 0 ? (finSum / finN).toFixed(1) : "0"].map(csvCell).join(";"));
  lines.push(["Atendimentos", "Taxa de retorno (%)", pct(returns, signed.length)].map(csvCell).join(";"));
  lines.push(["Exames", "Solicitados no período", examRequested].map(csvCell).join(";"));
  lines.push(["Exames", "Revisados no período", examReviewed].map(csvCell).join(";"));
  lines.push(["Exames", "Resultado aguardando revisão", examAwaiting].map(csvCell).join(";"));
  [...procByName.entries()].sort((a, b) => b[1] - a[1]).forEach(([name, n]) => lines.push(["Procedimentos", name, n].map(csvCell).join(";")));
  [...matByName.entries()].sort((a, b) => b[1] - a[1]).forEach(([name, q]) => lines.push(["Materiais consumidos", name, q].map(csvCell).join(";")));

  await logAudit(user, { action: "clinical.report.export", targetType: "report", targetLabel: "clinico-indicadores", detail: `Exportou indicadores clínicos (CSV, ${rangeLabel(range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="indicadores-clinicos.csv"' },
  });
}
