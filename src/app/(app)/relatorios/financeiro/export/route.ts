import { and, eq, gte, ne } from "drizzle-orm";
import { csvCell } from "@/lib/csv";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { payments, appointments, tissGuides } from "@/db/schema";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { brl, paymentMethodLabel } from "@/lib/format";
import { daysOverdue } from "@/lib/books";

// CSV financeiro (spec 13.3/13.0): exportação de dado sensível, permissionada
// (finance.view) e auditada, honrando período e vínculo de clínica.
const OPEN_STATUS = ["pending", "sent", "awaiting", "partially_paid"];

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "finance.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "finance.view", detail: "Tentou exportar o relatório financeiro sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const rangeP = url.searchParams.get("range") ?? undefined;
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  const profP = url.searchParams.get("prof") ?? undefined;
  const serviceP = url.searchParams.get("service") ?? undefined;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start } = rangeToDates(range);

  const clinicFilter = user.clinicId ? null : clinicP || null;
  const profFilter = profP || null;
  const serviceFilter = serviceP || null;
  // Mesmas bases da tela: Recebido = regime de caixa (paidAt no período, igual ao
  // MRR/dashboard); A receber/atraso = cobranças emitidas no período. Filtros de
  // clínica/profissional/serviço (§5.3) valem para as duas, para o CSV bater com a tela.
  const scopeConds = () => {
    const c = [tenantFilter(user, payments.companyId, payments.clinicId)];
    if (clinicFilter) c.push(eq(payments.clinicId, clinicFilter));
    if (profFilter) c.push(eq(appointments.doctorId, profFilter));
    if (serviceFilter) c.push(eq(appointments.serviceId, serviceFilter));
    return c;
  };
  const receivedConds = scopeConds();
  if (start) receivedConds.push(gte(payments.paidAt, start));
  const receivedRows = await db
    .select({ paid: payments.amountPaidCents, refunded: payments.amountRefundedCents, method: payments.method, settlementId: payments.settlementId, payerType: appointments.payerType })
    .from(payments)
    .leftJoin(appointments, eq(payments.appointmentId, appointments.id))
    .where(and(...receivedConds));

  const issuedConds = scopeConds();
  if (start) issuedConds.push(gte(payments.createdAt, start));
  const issuedRows = await db
    .select({ amount: payments.amountCents, paid: payments.amountPaidCents, status: payments.status, dueDate: payments.dueDate, payerType: appointments.payerType })
    .from(payments)
    .leftJoin(appointments, eq(payments.appointmentId, appointments.id))
    .where(and(...issuedConds));

  let received = 0, refunded = 0, open = 0, overdue = 0, reconciled = 0;
  const byMethod = new Map<string, number>();
  // §2.5: receita particular x convênio pela consulta vinculada.
  const payer = { private: { received: 0, open: 0 }, insurance: { received: 0, open: 0 } };
  for (const r of receivedRows) {
    received += r.paid;
    refunded += r.refunded;
    if (r.paid > 0) byMethod.set(r.method, (byMethod.get(r.method) ?? 0) + r.paid);
    if (r.paid > 0 && r.settlementId) reconciled += r.paid;
    const bucket = r.payerType === "insurance" ? payer.insurance : payer.private;
    bucket.received += r.paid;
  }
  for (const r of issuedRows) {
    if (!OPEN_STATUS.includes(r.status)) continue;
    const bucket = r.payerType === "insurance" ? payer.insurance : payer.private;
    const bal = Math.max(0, r.amount - r.paid);
    open += bal;
    bucket.open += bal;
    // Vencida pelo calendário de Brasília (daysOverdue), em sincronia com a
    // página do relatório; não pela meia-noite do servidor (UTC).
    if (r.dueDate && daysOverdue(new Date(`${r.dueDate}T00:00:00`)) > 0) overdue += bal;
  }

  // §2.5: realização do convênio pelas guias TISS.
  const tissConds = [tenantFilter(user, tissGuides.companyId, tissGuides.clinicId), ne(tissGuides.status, "cancelled")];
  if (clinicFilter) tissConds.push(eq(tissGuides.clinicId, clinicFilter));
  if (start) tissConds.push(gte(tissGuides.createdAt, start));
  const tissRows = await db.select({ totalCents: tissGuides.totalCents, settledCents: tissGuides.settledCents }).from(tissGuides).where(and(...tissConds));
  let tissBilled = 0, tissPaid = 0, tissGlossed = 0;
  for (const g of tissRows) {
    tissBilled += g.totalCents;
    if (g.settledCents != null) { tissPaid += g.settledCents; tissGlossed += Math.max(0, g.totalCents - g.settledCents); }
  }

  const lines: string[] = [["Seção", "Item", "Valor"].map(csvCell).join(";")];
  lines.push(["Período", rangeLabel(range), ""].map(csvCell).join(";"));
  lines.push(["Resumo", "Recebido (líquido)", brl(received - refunded)].map(csvCell).join(";"));
  lines.push(["Resumo", "A receber", brl(open)].map(csvCell).join(";"));
  lines.push(["Resumo", "Em atraso", brl(overdue)].map(csvCell).join(";"));
  lines.push(["Resumo", "Estornos", brl(refunded)].map(csvCell).join(";"));
  lines.push(["Conciliação", "Conciliado", brl(reconciled)].map(csvCell).join(";"));
  lines.push(["Conciliação", "A conciliar", brl(received - reconciled)].map(csvCell).join(";"));
  lines.push(["Pagador", "Particular - recebido", brl(payer.private.received)].map(csvCell).join(";"));
  lines.push(["Pagador", "Particular - a receber", brl(payer.private.open)].map(csvCell).join(";"));
  lines.push(["Pagador", "Convênio - recebido", brl(payer.insurance.received)].map(csvCell).join(";"));
  lines.push(["Pagador", "Convênio - a receber", brl(payer.insurance.open)].map(csvCell).join(";"));
  lines.push(["Convênio (TISS)", "Faturado", brl(tissBilled)].map(csvCell).join(";"));
  lines.push(["Convênio (TISS)", "Pago pela operadora", brl(tissPaid)].map(csvCell).join(";"));
  lines.push(["Convênio (TISS)", "Glosa", brl(tissGlossed)].map(csvCell).join(";"));
  [...byMethod.entries()].sort((a, b) => b[1] - a[1]).forEach(([m, v]) => lines.push(["Meios de pagamento", paymentMethodLabel[m] ?? m, brl(v)].map(csvCell).join(";")));

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "financeiro-receita", detail: `Exportou o relatório financeiro (CSV, ${rangeLabel(range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="financeiro.csv"' },
  });
}
