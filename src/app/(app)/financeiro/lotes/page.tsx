import Link from "next/link";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { tissBatches, tissGuides, insurers } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl } from "@/lib/format";
import { createBatch } from "@/lib/actions/tiss-batches";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import LinkPending from "@/components/ui/LinkPending";
import { IconArrowRight, IconWallet } from "@/components/icons";

export const metadata = { title: "Lotes de convênio" };

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const statusLabel: Record<string, string> = { open: "Aberto", sent: "Enviado", settled: "Conciliado", cancelled: "Cancelado" };
const statusBadge: Record<string, string> = { open: "badge-muted", sent: "badge-warn", settled: "badge-success", cancelled: "badge-danger" };

const PAGE_SIZE = 25;

export default async function LotesPage({ searchParams }: { searchParams: Promise<{ err?: string; pg?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const isManagement = MANAGEMENT.has(user.role);
  const { err, pg } = await searchParams;

  const batchWhere = tenantFilter(user, tissBatches.companyId, tissBatches.clinicId);
  const [{ n: totalBatches } = { n: 0 }] = await db.select({ n: count() }).from(tissBatches).where(batchWhere);
  const pageCount = Math.max(1, Math.ceil(totalBatches / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(pg) || 1), pageCount);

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
    .where(batchWhere)
    .orderBy(desc(tissBatches.number))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  const rangeFrom = totalBatches === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeTo = Math.min(page * PAGE_SIZE, totalBatches);
  const pageHref = (n: number) => `/financeiro/lotes${n > 1 ? `?pg=${n}` : ""}`;

  // Operadoras com guias emitidas e ainda sem lote (prontas para faturar).
  const ready = await db
    .select({ insurerId: tissGuides.insurerId, insurerName: insurers.name, n: sql<number>`count(*)`, total: sql<number>`coalesce(sum(${tissGuides.totalCents}),0)` })
    .from(tissGuides)
    .innerJoin(insurers, eq(tissGuides.insurerId, insurers.id))
    .where(and(eq(tissGuides.status, "issued"), isNull(tissGuides.batchId), tenantFilter(user, tissGuides.companyId, tissGuides.clinicId)))
    .groupBy(tissGuides.insurerId, insurers.name);

  const errMsg = err === "vazio" ? "Não há guias emitidas sem lote para essa operadora." : err === "operadora" ? "Escolha uma operadora válida." : null;

  return (
    <div className="stagger">
      <PageHeader Icon={IconWallet} iconColor="#0369a1" title="Lotes de convênio" subtitle="Agrupe as guias emitidas por operadora e concilie o pagamento.">
        <Link href="/financeiro/guias" className="btn btn-outline">Ver guias</Link>
      </PageHeader>

      {errMsg ? <p className="anim-field mb-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{errMsg}</p> : null}

      {isManagement ? (
        <div className="card card-pad mb-5" data-batch-produce>
          <h2 className="section-title mb-3">Produzir um lote</h2>
          {ready.length === 0 ? (
            <p className="text-sm text-muted">Nenhuma guia emitida pronta para faturar. Emita guias de convênio para montar um lote.</p>
          ) : (
            <form action={createBatch} className="flex flex-wrap items-end gap-3" data-batch-produce-form>
              <label className="block text-xs">Operadora
                <select name="insurerId" required className="select select-sm w-64" data-batch-insurer defaultValue="">
                  <option value="" disabled>Escolha a operadora</option>
                  {ready.map((r) => (
                    <option key={r.insurerId} value={r.insurerId ?? ""}>{r.insurerName} — {Number(r.n)} guia(s) · {brl(Number(r.total))}</option>
                  ))}
                </select>
              </label>
              <SubmitButton className="btn btn-sm btn-primary" data-batch-produce-submit pendingLabel="Produzindo...">Produzir lote</SubmitButton>
            </form>
          )}
        </div>
      ) : null}

      {totalBatches > PAGE_SIZE ? (
        <div className="mb-2 flex items-center justify-end">
          <span className="text-xs text-faint" data-batches-range>{rangeFrom}–{rangeTo} de {totalBatches}</span>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <div className="card card-pad text-sm text-muted">Nenhum lote ainda.</div>
      ) : (
        <>
        {/* Celular: cada lote vira um cartão (tabelas→cartões), sem rolar de lado. */}
        <div className="md:hidden">
          <ul className="stagger-cards space-y-2" data-batches-cards>
            {rows.map((r) => (
              <li key={r.id} className="card card-pad" data-batch-row data-batch-status={r.status}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={`/financeiro/lotes/${r.id}`} className="link font-semibold">{r.number}</Link>
                    <div className="truncate text-xs text-faint">{r.insurerName ?? "—"} · {r.guideCount} guia(s)</div>
                  </div>
                  <span className={`badge shrink-0 ${statusBadge[r.status] ?? "badge-muted"}`}><span className="dot" /> {statusLabel[r.status] ?? r.status}</span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                  <span className="text-muted">Faturado <span className="font-semibold text-ink">{brl(r.totalCents)}</span></span>
                  {r.status === "settled" ? (
                    <span className="text-muted">Pago <span className="font-semibold text-ink">{brl(r.settledCents)}</span>{r.settledCents < r.totalCents ? <span className="ml-1 badge badge-danger text-[10px]" data-batch-glosa>glosa {brl(r.totalCents - r.settledCents)}</span> : null}</span>
                  ) : null}
                </div>
                <Link href={`/financeiro/lotes/${r.id}`} className="btn btn-sm btn-outline mt-3 w-full">Abrir <IconArrowRight className="h-4 w-4" /></Link>
              </li>
            ))}
          </ul>
        </div>
        <div className="card hidden overflow-x-auto md:block">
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
                <tr key={r.id} className="group border-b border-line transition-colors last:border-0 hover:bg-brand-50" data-batch-row data-batch-status={r.status}>
                  <td className="px-4 py-3">
                    <Link href={`/financeiro/lotes/${r.id}`} className="link font-semibold group-hover:decoration-brand">{r.number}</Link>
                  </td>
                  <td className="px-4 py-3 text-ink">{r.insurerName ?? "—"}</td>
                  <td className="px-4 py-3 text-muted">{r.guideCount}</td>
                  <td className="px-4 py-3 text-ink">{brl(r.totalCents)}</td>
                  <td className="px-4 py-3 text-ink">
                    {r.status === "settled" ? (
                      <>
                        {brl(r.settledCents)}
                        {r.settledCents < r.totalCents ? (
                          <span className="ml-2 badge badge-danger text-[10px]" data-batch-glosa>glosa {brl(r.totalCents - r.settledCents)}</span>
                        ) : null}
                      </>
                    ) : "—"}
                  </td>
                  <td className="px-4 py-3"><span className={`badge ${statusBadge[r.status] ?? "badge-muted"}`}><span className="dot" /> {statusLabel[r.status] ?? r.status}</span></td>
                  <td className="px-4 py-3 text-right"><Link href={`/financeiro/lotes/${r.id}`} className="btn btn-sm btn-outline" data-batch-open>Abrir <IconArrowRight className="h-4 w-4" /></Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
      {pageCount > 1 ? (
        <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Paginação de lotes" data-batches-pagination>
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className="btn btn-sm btn-outline" data-page-prev>Anteriores<LinkPending /></Link>
          ) : <span />}
          <span className="text-xs text-faint">Página {page} de {pageCount}</span>
          {page < pageCount ? (
            <Link href={pageHref(page + 1)} className="btn btn-sm btn-outline" data-page-next>Próximos<LinkPending /></Link>
          ) : <span />}
        </nav>
      ) : null}
    </div>
  );
}
