import Link from "next/link";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { tissBatches, tissGuides, insurers } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl } from "@/lib/format";
import { createBatch } from "@/lib/actions/tiss-batches";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Lotes de convênio" };

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const statusLabel: Record<string, string> = { open: "Aberto", sent: "Enviado", settled: "Conciliado", cancelled: "Cancelado" };
const statusBadge: Record<string, string> = { open: "badge-muted", sent: "badge-warn", settled: "badge-success", cancelled: "badge-danger" };

export default async function LotesPage({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const isManagement = MANAGEMENT.has(user.role);
  const { err } = await searchParams;

  const rows = await db
    .select({
      id: tissBatches.id,
      number: tissBatches.number,
      insurerName: tissBatches.insurerName,
      status: tissBatches.status,
      totalCents: tissBatches.totalCents,
      settledCents: tissBatches.settledCents,
      guideCount: tissBatches.guideCount,
      createdAt: tissBatches.createdAt,
    })
    .from(tissBatches)
    .where(tenantFilter(user, tissBatches.companyId, tissBatches.clinicId))
    .orderBy(desc(tissBatches.number));

  // Operadoras com guias emitidas e ainda sem lote (prontas para faturar).
  const ready = await db
    .select({ insurerId: tissGuides.insurerId, insurerName: insurers.name, n: sql<number>`count(*)`, total: sql<number>`coalesce(sum(${tissGuides.totalCents}),0)` })
    .from(tissGuides)
    .innerJoin(insurers, eq(tissGuides.insurerId, insurers.id))
    .where(and(eq(tissGuides.status, "issued"), isNull(tissGuides.batchId), tenantFilter(user, tissGuides.companyId, tissGuides.clinicId)))
    .groupBy(tissGuides.insurerId, insurers.name);

  const errMsg = err === "vazio" ? "Não há guias emitidas sem lote para essa operadora." : err === "operadora" ? "Escolha uma operadora válida." : null;

  return (
    <div>
      <PageHeader title="Lotes de convênio" subtitle="Agrupe as guias emitidas por operadora e concilie o pagamento.">
        <Link href="/financeiro/guias" className="btn btn-outline">Ver guias</Link>
      </PageHeader>

      {errMsg ? <p className="mb-4 rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{errMsg}</p> : null}

      {isManagement ? (
        <div className="card card-pad mb-5" data-batch-produce>
          <h2 className="section-title mb-3">Produzir um lote</h2>
          {ready.length === 0 ? (
            <p className="text-sm text-muted">Nenhuma guia emitida pronta para faturar. Emita guias de convênio para montar um lote.</p>
          ) : (
            <form action={createBatch} className="flex flex-wrap items-end gap-3" data-batch-produce-form>
              <label className="block text-xs">Operadora
                <select name="insurerId" className="select select-sm w-64" data-batch-insurer defaultValue="">
                  <option value="" disabled>Escolha a operadora</option>
                  {ready.map((r) => (
                    <option key={r.insurerId} value={r.insurerId ?? ""}>{r.insurerName} — {Number(r.n)} guia(s) · {brl(Number(r.total))}</option>
                  ))}
                </select>
              </label>
              <button type="submit" className="btn btn-sm btn-primary" data-batch-produce-submit>Produzir lote</button>
            </form>
          )}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="card card-pad text-sm text-muted">Nenhum lote ainda.</div>
      ) : (
        <div className="card overflow-hidden">
          <table className="w-full text-sm" data-batches-table>
            <thead>
              <tr className="border-b border-line text-left text-xs text-faint">
                <th className="px-4 py-3">Nº</th>
                <th className="px-4 py-3">Operadora</th>
                <th className="px-4 py-3">Guias</th>
                <th className="px-4 py-3">Faturado</th>
                <th className="px-4 py-3">Pago</th>
                <th className="px-4 py-3">Situação</th>
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0" data-batch-row data-batch-status={r.status}>
                  <td className="px-4 py-3 font-medium text-ink">{r.number}</td>
                  <td className="px-4 py-3 text-ink">{r.insurerName ?? "—"}</td>
                  <td className="px-4 py-3 text-muted">{r.guideCount}</td>
                  <td className="px-4 py-3 text-ink">{brl(r.totalCents)}</td>
                  <td className="px-4 py-3 text-ink">{r.status === "settled" ? brl(r.settledCents) : "—"}</td>
                  <td className="px-4 py-3"><span className={`badge ${statusBadge[r.status] ?? "badge-muted"}`}><span className="dot" /> {statusLabel[r.status] ?? r.status}</span></td>
                  <td className="px-4 py-3 text-right"><Link href={`/financeiro/lotes/${r.id}`} className="btn btn-sm btn-outline" data-batch-open>Abrir <IconArrowRight className="h-4 w-4" /></Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
