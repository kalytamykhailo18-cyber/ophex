import { and, eq, gte } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { payments } from "@/db/schema";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { brl, paymentMethodLabel } from "@/lib/format";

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
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start } = rangeToDates(range);

  const clinicFilter = user.clinicId ? null : clinicP || null;
  const conds = [tenantFilter(user, payments.companyId, payments.clinicId)];
  if (clinicFilter) conds.push(eq(payments.clinicId, clinicFilter));
  if (start) conds.push(gte(payments.createdAt, start));

  const rows = await db
    .select({ amount: payments.amountCents, paid: payments.amountPaidCents, refunded: payments.amountRefundedCents, method: payments.method, status: payments.status, dueDate: payments.dueDate, settlementId: payments.settlementId })
    .from(payments)
    .where(and(...conds));

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let received = 0, refunded = 0, open = 0, overdue = 0, reconciled = 0;
  const byMethod = new Map<string, number>();
  for (const r of rows) {
    received += r.paid;
    refunded += r.refunded;
    if (r.paid > 0) byMethod.set(r.method, (byMethod.get(r.method) ?? 0) + r.paid);
    if (r.paid > 0 && r.settlementId) reconciled += r.paid;
    if (OPEN_STATUS.includes(r.status)) {
      const bal = Math.max(0, r.amount - r.paid);
      open += bal;
      if (r.dueDate && new Date(`${r.dueDate}T00:00:00`) < today) overdue += bal;
    }
  }

  const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines: string[] = [["Seção", "Item", "Valor"].map(csvCell).join(";")];
  lines.push(["Período", rangeLabel(range), ""].map(csvCell).join(";"));
  lines.push(["Resumo", "Recebido (líquido)", brl(received - refunded)].map(csvCell).join(";"));
  lines.push(["Resumo", "A receber", brl(open)].map(csvCell).join(";"));
  lines.push(["Resumo", "Em atraso", brl(overdue)].map(csvCell).join(";"));
  lines.push(["Resumo", "Estornos", brl(refunded)].map(csvCell).join(";"));
  lines.push(["Conciliação", "Conciliado", brl(reconciled)].map(csvCell).join(";"));
  lines.push(["Conciliação", "A conciliar", brl(received - reconciled)].map(csvCell).join(";"));
  [...byMethod.entries()].sort((a, b) => b[1] - a[1]).forEach(([m, v]) => lines.push(["Meios de pagamento", paymentMethodLabel[m] ?? m, brl(v)].map(csvCell).join(";")));

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "financeiro-receita", detail: `Exportou o relatório financeiro (CSV, ${rangeLabel(range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="financeiro.csv"' },
  });
}
