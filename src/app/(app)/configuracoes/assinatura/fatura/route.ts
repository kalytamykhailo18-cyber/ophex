import { and, eq } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { db } from "@/db";
import { invoices, companies } from "@/db/schema";
import { brl } from "@/lib/format";

// Download de uma fatura da assinatura (spec 9.3), restrito a billing.manage e
// auditado. Recibo em texto; o PDF real do Stripe entra na Fase 4.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "billing.manage")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "billing.manage", detail: "Tentou baixar uma fatura sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }
  const id = new URL(req.url).searchParams.get("id") ?? "";
  const rows = await db.select().from(invoices).where(and(eq(invoices.id, id), eq(invoices.companyId, user.companyId))).limit(1);
  const inv = rows[0];
  if (!inv) return new Response("Fatura não encontrada.", { status: 404 });
  const comp = await db.select({ name: companies.name }).from(companies).where(eq(companies.id, user.companyId)).limit(1);

  const statusLabel: Record<string, string> = { open: "Em aberto", paid: "Paga", failed: "Falhou", void: "Anulada" };
  const lines = [
    "OPHEX — Recibo de assinatura",
    "================================",
    `Clínica: ${comp[0]?.name ?? "—"}`,
    `Fatura: ${inv.reference}`,
    `Referência: ${inv.id}`,
    `Valor: ${brl(inv.amountCents)}`,
    `Situação: ${statusLabel[inv.status] ?? inv.status}`,
    `Emitida em: ${inv.issuedAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}`,
    inv.paidAt ? `Paga em: ${inv.paidAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : "",
    inv.periodStart && inv.periodEnd ? `Período: ${inv.periodStart} a ${inv.periodEnd}` : "",
    "",
    "Cobrança da assinatura Ophex (via Stripe). Documento gerado pelo sistema.",
  ].filter(Boolean);

  await logAudit(user, { action: "billing.invoice_download", targetType: "invoice", targetId: inv.id, detail: `Baixou a fatura ${inv.reference}` });

  return new Response(lines.join("\r\n"), {
    status: 200,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="fatura-${inv.id.slice(0, 8)}.txt"` },
  });
}
