import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { tissGuides, patients } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl } from "@/lib/format";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Guias de convênio" };

const typeLabel: Record<string, string> = { consulta: "Consulta", sp_sadt: "SP/SADT" };
const statusLabel: Record<string, string> = { draft: "Rascunho", issued: "Emitida", cancelled: "Cancelada" };
const statusBadge: Record<string, string> = { draft: "badge-muted", issued: "badge-success", cancelled: "badge-danger" };

export default async function GuiasPage() {
  const user = await requireUser();
  await requireCap(user, "finance.view");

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
    .where(tenantFilter(user, tissGuides.companyId, tissGuides.clinicId))
    .orderBy(desc(tissGuides.number));

  const open = rows.filter((r) => r.status !== "cancelled");
  const draftCount = rows.filter((r) => r.status === "draft").length;
  const issuedCount = rows.filter((r) => r.status === "issued").length;
  const openTotal = open.reduce((s, r) => s + r.totalCents, 0);

  return (
    <div>
      <PageHeader title="Guias de convênio" subtitle="Guias TISS geradas a partir das consultas em convênio.">
        <Link href="/financeiro" className="btn btn-outline">Voltar ao financeiro</Link>
      </PageHeader>

      <div className="mb-5 grid gap-3 sm:grid-cols-3">
        <div className="card card-pad"><p className="text-xs text-faint">Rascunhos</p><p className="text-xl font-semibold text-ink">{draftCount}</p></div>
        <div className="card card-pad"><p className="text-xs text-faint">Emitidas</p><p className="text-xl font-semibold text-ink">{issuedCount}</p></div>
        <div className="card card-pad"><p className="text-xs text-faint">Valor em guias ativas</p><p className="text-xl font-semibold text-ink">{brl(openTotal)}</p></div>
      </div>

      {rows.length === 0 ? (
        <div className="card card-pad text-sm text-muted">
          Nenhuma guia ainda. Marque uma consulta como convênio e gere a guia pela tela da consulta.
        </div>
      ) : (
        <div className="card overflow-hidden">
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
    </div>
  );
}
