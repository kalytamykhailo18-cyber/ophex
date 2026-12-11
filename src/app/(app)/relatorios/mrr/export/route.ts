import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { recurringRevenue } from "@/lib/reports-server";
import { brl } from "@/lib/format";

// CSV da receita recorrente (spec 13.2/13.0): permissionado (finance.view),
// auditado, honrando o vínculo de clínica. Espelha a página: recebido mês a mês,
// MRR estimado e recorrência de pacientes.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "finance.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "finance.view", detail: "Tentou exportar o relatório de receita recorrente sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  const clinicFilter = user.clinicId ? null : clinicP || null;

  const { months, mrrRunRate, completeMonthsUsed, totalReceived, payingPatients, recurringPatients } = await recurringRevenue(user, { clinicFilter, monthsBack: 12 });

  const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines: string[] = [["Seção", "Item", "Valor"].map(csvCell).join(";")];
  lines.push(["Resumo", `MRR estimado (média de ${completeMonthsUsed} meses fechados)`, brl(mrrRunRate)].map(csvCell).join(";"));
  lines.push(["Resumo", "Recebido (12 meses)", brl(totalReceived)].map(csvCell).join(";"));
  lines.push(["Resumo", "Pacientes pagantes", payingPatients].map(csvCell).join(";"));
  lines.push(["Resumo", "Pacientes recorrentes", recurringPatients].map(csvCell).join(";"));
  months.forEach((m) => lines.push(["Recebido por mês", m.label, brl(m.netCents)].map(csvCell).join(";")));

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "financeiro-mrr", detail: "Exportou a receita recorrente (CSV, 12 meses)" });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="receita-recorrente.csv"' },
  });
}
