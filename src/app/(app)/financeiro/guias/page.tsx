import Link from "next/link";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { tissGuides, patients } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl } from "@/lib/format";
import PageHeader from "@/components/PageHeader";
import LinkPending from "@/components/ui/LinkPending";
import { IconArrowRight, IconWallet } from "@/components/icons";

export const metadata = { title: "Guias de convênio" };

const typeLabel: Record<string, string> = { consulta: "Consulta", sp_sadt: "SP/SADT" };
const statusLabel: Record<string, string> = { draft: "Rascunho", issued: "Emitida", cancelled: "Cancelada" };
const statusBadge: Record<string, string> = { draft: "badge-muted", issued: "badge-success", cancelled: "badge-danger" };

const PAGE_SIZE = 25;

export default async function GuiasPage({ searchParams }: { searchParams: Promise<{ pg?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const { pg } = await searchParams;

  const where = tenantFilter(user, tissGuides.companyId, tissGuides.clinicId);
  // Tiles e total em SQL para não depender de carregar todas as guias (a lista é paginada).
  const [agg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      draft: sql<number>`count(*) filter (where ${tissGuides.status} = 'draft')::int`,
      issued: sql<number>`count(*) filter (where ${tissGuides.status} = 'issued')::int`,
      openTotal: sql<number>`coalesce(sum(${tissGuides.totalCents}) filter (where ${tissGuides.status} <> 'cancelled'), 0)::int`,
    })
    .from(tissGuides)
    .where(where);
  const totalGuides = agg?.total ?? 0;
  const draftCount = agg?.draft ?? 0;
  const issuedCount = agg?.issued ?? 0;
  const openTotal = agg?.openTotal ?? 0;
  const pageCount = Math.max(1, Math.ceil(totalGuides / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(pg) || 1), pageCount);

  const rows = await db
    .select({
      id: tissGuides.id,
      number: tissGuides.number,
      guideType: tissGuides.guideType,
      status: tissGuides.status,
      insurerName: tissGuides.insurerName,
      planName: tissGuides.planName,
      totalCents: tissGuides.totalCents,
      createdAt: tissGuides.createdAt,
      patientName: patients.name,
    })
    .from(tissGuides)
    .leftJoin(patients, eq(tissGuides.patientId, patients.id))
    .where(where)
    .orderBy(desc(tissGuides.number))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  const rangeFrom = totalGuides === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeTo = Math.min(page * PAGE_SIZE, totalGuides);
  const pageHref = (n: number) => `/financeiro/guias${n > 1 ? `?pg=${n}` : ""}`;

  return (
    <div>
      <PageHeader Icon={IconWallet} iconColor="#0e7490" title="Guias de convênio" subtitle="Guias TISS geradas a partir das consultas em convênio.">
        <Link href="/financeiro" className="btn btn-outline">Voltar ao financeiro</Link>
      </PageHeader>

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <div className="card card-pad"><p className="text-xs text-faint">Rascunhos</p><p className="text-xl font-semibold text-ink">{draftCount}</p></div>
        <div className="card card-pad"><p className="text-xs text-faint">Emitidas</p><p className="text-xl font-semibold text-ink">{issuedCount}</p></div>
        <div className="card card-pad"><p className="text-xs text-faint">Valor em guias ativas</p><p className="text-xl font-semibold text-ink">{brl(openTotal)}</p></div>
      </div>

      {totalGuides > PAGE_SIZE ? (
        <div className="mb-2 flex items-center justify-end">
          <span className="text-xs text-faint" data-guides-range>{rangeFrom}–{rangeTo} de {totalGuides}</span>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <div className="card card-pad text-sm text-muted">
          Nenhuma guia ainda. Marque uma consulta como convênio e gere a guia pela tela da consulta.
        </div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full text-sm" data-guides-table>
            <thead>
              <tr className="border-b border-line text-left text-xs text-faint">
                <th className="px-4 py-3">Nº</th>
                <th className="px-4 py-3">Paciente</th>
                <th className="px-4 py-3">Convênio</th>
                <th className="px-4 py-3">Tipo</th>
                <th className="px-4 py-3">Valor</th>
                <th className="px-4 py-3">Situação</th>
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-line last:border-0" data-guide-row data-guide-status={r.status}>
                  <td className="px-4 py-3 font-medium text-ink">{r.number}</td>
                  <td className="px-4 py-3 text-ink">{r.patientName ?? "—"}</td>
                  <td className="px-4 py-3 text-muted">{[r.insurerName, r.planName].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="px-4 py-3 text-muted">{typeLabel[r.guideType] ?? r.guideType}</td>
                  <td className="px-4 py-3 text-ink">{brl(r.totalCents)}</td>
                  <td className="px-4 py-3"><span className={`badge ${statusBadge[r.status] ?? "badge-muted"}`}><span className="dot" /> {statusLabel[r.status] ?? r.status}</span></td>
                  <td className="px-4 py-3 text-right"><Link href={`/financeiro/guias/${r.id}`} className="btn btn-sm btn-outline" data-guide-open>Abrir <IconArrowRight className="h-4 w-4" /></Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {pageCount > 1 ? (
        <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Paginação de guias" data-guides-pagination>
          {page > 1 ? (
            <Link href={pageHref(page - 1)} className="btn btn-sm btn-outline" data-page-prev>Anteriores<LinkPending /></Link>
          ) : <span />}
          <span className="text-xs text-faint">Página {page} de {pageCount}</span>
          {page < pageCount ? (
            <Link href={pageHref(page + 1)} className="btn btn-sm btn-outline" data-page-next>Próximas<LinkPending /></Link>
          ) : <span />}
        </nav>
      ) : null}
    </div>
  );
}
