import { and, desc, eq, inArray } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { payments, payables, patients } from "@/db/schema";
import { AR_OPEN_STATUSES, payableStatusLabel } from "@/lib/books";
import { paymentStatusLabel } from "@/lib/format";

// CSV de contas a receber (AR) ou a pagar (AP), auditado (spec 9.2).
// Exportação é ação financeira restrita (finance.books).
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "finance.books")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "finance.books", detail: "Tentou exportar contas sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }
  const kind = new URL(req.url).searchParams.get("kind") === "ap" ? "ap" : "ar";
  const csvCell = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const reais = (cents: number) => (cents / 100).toFixed(2).replace(".", ",");

  let header: string[];
  let lines: string[] = [];

  if (kind === "ap") {
    const rows = await db
      .select({ description: payables.description, category: payables.category, supplier: payables.supplier, amountCents: payables.amountCents, dueDate: payables.dueDate, status: payables.status, recurrence: payables.recurrence })
      .from(payables)
      .where(tenantFilter(user, payables.companyId, payables.clinicId))
      .orderBy(desc(payables.createdAt));
    header = ["Descrição", "Categoria", "Fornecedor", "Valor", "Vencimento", "Status", "Recorrência"];
    lines = rows.map((r) => [r.description, r.category, r.supplier, reais(r.amountCents), r.dueDate ?? "", payableStatusLabel[r.status] ?? r.status, r.recurrence].map(csvCell).join(";"));
  } else {
    const rows = await db
      .select({ description: payments.description, patientName: patients.name, isManual: payments.isManual, amountCents: payments.amountCents, amountPaidCents: payments.amountPaidCents, dueDate: payments.dueDate, status: payments.status })
      .from(payments)
      .leftJoin(patients, eq(payments.patientId, patients.id))
      .where(and(tenantFilter(user, payments.companyId, payments.clinicId), inArray(payments.status, [...AR_OPEN_STATUSES])))
      .orderBy(desc(payments.createdAt));
    header = ["Descrição", "Paciente/Origem", "Valor", "Recebido", "Saldo", "Vencimento", "Status"];
    lines = rows.map((r) =>
      [r.description, r.isManual ? "Manual" : (r.patientName ?? "—"), reais(r.amountCents), reais(r.amountPaidCents), reais(Math.max(0, r.amountCents - r.amountPaidCents)), r.dueDate ?? "", paymentStatusLabel[r.status] ?? r.status]
        .map(csvCell)
        .join(";"),
    );
  }

  await logAudit(user, { action: "books.export", targetType: "report", detail: `Exportou ${kind === "ap" ? "contas a pagar" : "recebíveis"} (CSV, ${lines.length} linhas)` });

  const csv = "﻿" + [header.map(csvCell).join(";"), ...lines].join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${kind === "ap" ? "contas-a-pagar" : "recebiveis"}.csv"` },
  });
}
