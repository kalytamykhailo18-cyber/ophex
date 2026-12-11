import { and, asc, eq } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { clinics } from "@/db/schema";
import { listStockItems } from "@/lib/stock-server";
import { canManageStock, isLowStock } from "@/lib/stock";

// CSV do estoque da clínica (spec 14.11): auditado e restrito a dono/admin/gerente.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!canManageStock(user.role)) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "estoque", detail: "Tentou exportar o estoque sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  // Resolve a clínica dentro do escopo do usuário (clinicId fixo prevalece).
  // Mesma ordem da tela (nome asc), para o padrão da empresa cair na mesma clínica.
  const list = await db.select({ id: clinics.id, name: clinics.name }).from(clinics).where(and(eq(clinics.companyId, user.companyId), tenantFilter(user, clinics.companyId, clinics.id))).orderBy(asc(clinics.name));
  const clinic = user.clinicId ? list.find((c) => c.id === user.clinicId) : (clinicP ? list.find((c) => c.id === clinicP) : list[0]);
  if (!clinic) return new Response("Clínica não encontrada.", { status: 404 });

  const items = await listStockItems(user, clinic.id);

  const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines: string[] = [];
  lines.push([`Estoque: ${clinic.name}`, "", "", "", "", "", ""].map(csvCell).join(";"));
  lines.push(["Item", "Unidade", "Saldo", "Nível mínimo", "Situação", "Fornecedor", "Procedimentos vinculados"].map(csvCell).join(";"));
  for (const i of items) {
    const status = !i.active ? "inativo" : isLowStock(i) ? "baixo" : "ok";
    lines.push([i.name, i.unit ?? "", i.quantity, i.lowStockThreshold, status, i.supplier ?? "", i.linkedProcedures].map(csvCell).join(";"));
  }

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "estoque", detail: `Exportou o estoque de "${clinic.name}" (CSV, ${items.length} item(ns)).` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="estoque.csv"' },
  });
}
