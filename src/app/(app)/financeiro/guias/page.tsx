import Link from "next/link";
import { and, desc, eq, sql } from "drizzle-orm";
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
const GUIDE_STATUSES = ["draft", "issued", "cancelled"] as const;
type GuideStatus = (typeof GUIDE_STATUSES)[number];

export default async function GuiasPage({ searchParams }: { searchParams: Promise<{ pg?: string; status?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const { pg, status: statusParam } = await searchParams;
  const activeStatus: GuideStatus | null = GUIDE_STATUSES.includes(statusParam as GuideStatus) ? (statusParam as GuideStatus) : null;

  const where = tenantFilter(user, tissGuides.companyId, tissGuides.clinicId);
  // Tiles sempre mostram o total geral (são a navegação); a lista é que filtra.
  const [agg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      draft: sql<number>`count(*) filter (where ${tissGuides.status} = 'draft')::int`,
      issued: sql<number>`count(*) filter (where ${tissGuides.status} = 'issued')::int`,
      cancelled: sql<number>`count(*) filter (where ${tissGuides.status} = 'cancelled')::int`,
      openTotal: sql<number>`coalesce(sum(${tissGuides.totalCents}) filter (where ${tissGuides.status} <> 'cancelled'), 0)::int`,
    })
    .from(tissGuides)
    .where(where);
  const totalGuides = agg?.total ?? 0;
  const draftCount = agg?.draft ?? 0;
  const issuedCount = agg?.issued ?? 0;
  const cancelledCount = agg?.cancelled ?? 0;
  const openTotal = agg?.openTotal ?? 0;

  const listWhere = activeStatus ? and(where, eq(tissGuides.status, activeStatus)) : where;
  const filteredTotal = activeStatus === "draft" ? draftCount : activeStatus === "issued" ? issuedCount : activeStatus === "cancelled" ? cancelledCount : totalGuides;
  const pageCount = Math.max(1, Math.ceil(filteredTotal / PAGE_SIZE));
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
    .where(listWhere)
    .orderBy(desc(tissGuides.number))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);
  const rangeFrom = filteredTotal === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeTo = Math.min(page * PAGE_SIZE, filteredTotal);
  const statusQs = activeStatus ? `status=${activeStatus}` : "";
  const pageHref = (n: number) => `/financeiro/guias${n > 1 || statusQs ? `?${[n > 1 ? `pg=${n}` : "", statusQs].filter(Boolean).join("&")}` : ""}`;
  const filterHref = (s: GuideStatus | null) => `/financeiro/guias${s ? `?status=${s}` : ""}`;

  return (
    <div className="stagger">
      <PageHeader Icon={IconWallet} iconColor="#0e7490" title="Guias de convênio" subtitle="Guias TISS geradas a partir das consultas em convênio.">
        <Link href="/financeiro" className="btn btn-outline">Voltar ao financeiro</Link>
      </PageHeader>

      <div className="stagger-cards mb-3 grid gap-3 sm:grid-cols-3">
        <Link href={filterHref(activeStatus === "draft" ? null : "draft")} aria-current={activeStatus === "draft" ? "true" : undefined} className={`card card-pad card-hover ${activeStatus === "draft" ? "ring-2 ring-brand" : ""}`} data-guide-tile="draft">
          <p className="text-xs text-faint">Rascunhos</p><p className="text-xl font-semibold text-ink">{draftCount}</p>
        </Link>
        <Link href={filterHref(activeStatus === "issued" ? null : "issued")} aria-current={activeStatus === "issued" ? "true" : undefined} className={`card card-pad card-hover ${activeStatus === "issued" ? "ring-2 ring-brand" : ""}`} data-guide-tile="issued">
          <p className="text-xs text-faint">Emitidas</p><p className="text-xl font-semibold text-ink">{issuedCount}</p>
        </Link>
        <div className="card card-pad"><p className="text-xs text-faint">Valor em guias ativas</p><p className="text-xl font-semibold text-ink">{brl(openTotal)}</p></div>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <Link href={filterHref(null)} aria-current={!activeStatus ? "true" : undefined} className="chip" data-guide-filter="all">Todas ({totalGuides})</Link>
        <Link href={filterHref("draft")} aria-current={activeStatus === "draft" ? "true" : undefined} className="chip" data-guide-filter="draft">Rascunhos ({draftCount})</Link>
        <Link href={filterHref("issued")} aria-current={activeStatus === "issued" ? "true" : undefined} className="chip" data-guide-filter="issued">Emitidas ({issuedCount})</Link>
        <Link href={filterHref("cancelled")} aria-current={activeStatus === "cancelled" ? "true" : undefined} className="chip" data-guide-filter="cancelled">Canceladas ({cancelledCount})</Link>
      </div>

      {filteredTotal > PAGE_SIZE ? (
        <div className="mb-2 flex items-center justify-end">
          <span className="text-xs text-faint" data-guides-range>{rangeFrom}–{rangeTo} de {filteredTotal}</span>
        </div>
      ) : null}
      {rows.length === 0 ? (
        <div className="card card-pad text-sm text-muted" data-guides-empty>
          {activeStatus ? (
            <>Nenhuma guia {statusLabel[activeStatus].toLowerCase()} no momento. <Link href={filterHref(null)} className="link" data-guides-empty-clear>Ver todas as guias</Link>.</>
          ) : (
            <>Nenhuma guia ainda. Marque uma consulta como convênio e gere a guia pela tela da consulta.</>
          )}
        </div>
      ) : (
        <>
        {/* Celular: cada guia vira um cartão (tabelas→cartões), sem rolar de lado. */}
        <div className="md:hidden">
          <ul className="stagger-cards space-y-2" data-guides-cards>
            {rows.map((r) => (
              <li key={r.id} className="card card-pad" data-guide-row data-guide-status={r.status}>
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={`/financeiro/guias/${r.id}`} className="link font-semibold">{r.number}</Link>
                    <div className="truncate text-xs text-faint">{r.patientName ?? "—"}</div>
                  </div>
                  <span className={`badge shrink-0 ${statusBadge[r.status] ?? "badge-muted"}`}><span className="dot" /> {statusLabel[r.status] ?? r.status}</span>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate text-muted">{[r.insurerName, r.planName].filter(Boolean).join(" · ") || "—"} · {typeLabel[r.guideType] ?? r.guideType}</span>
                  <span className="shrink-0 font-semibold text-ink">{brl(r.totalCents)}</span>
                </div>
                <Link href={`/financeiro/guias/${r.id}`} className="btn btn-sm btn-outline mt-3 w-full">Abrir <IconArrowRight className="h-4 w-4" /></Link>
              </li>
            ))}
          </ul>
        </div>
        <div className="card hidden overflow-x-auto md:block">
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
                <tr key={r.id} className="group border-b border-line transition-colors last:border-0 hover:bg-brand-50" data-guide-row data-guide-status={r.status}>
                  <td className="px-4 py-3">
                    <Link href={`/financeiro/guias/${r.id}`} className="link font-semibold group-hover:decoration-brand">{r.number}</Link>
                  </td>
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
        </>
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
