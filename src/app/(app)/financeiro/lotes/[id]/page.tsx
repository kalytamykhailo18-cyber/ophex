import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { tissBatches, tissGuides, patients } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl } from "@/lib/format";
import { markBatchSent, settleBatch, cancelBatch } from "@/lib/actions/tiss-batches";
import PageHeader from "@/components/PageHeader";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSettleButton from "@/components/financeiro/ConfirmSettleButton";

export const metadata = { title: "Lote de convênio" };

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const statusLabel: Record<string, string> = { open: "Aberto", sent: "Enviado", settled: "Conciliado", cancelled: "Cancelado" };
const statusBadge: Record<string, string> = { open: "badge-muted", sent: "badge-warn", settled: "badge-success", cancelled: "badge-danger" };

export default async function LoteDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ err?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const { id } = await params;
  const { err } = await searchParams;
  const isManagement = MANAGEMENT.has(user.role);

  const rows = await db
    .select({
      id: tissBatches.id,
      number: tissBatches.number,
      insurerName: tissBatches.insurerName,
      status: tissBatches.status,
      totalCents: tissBatches.totalCents,
      settledCents: tissBatches.settledCents,
      guideCount: tissBatches.guideCount,
      sentAt: tissBatches.sentAt,
      settledAt: tissBatches.settledAt,
      createdByName: tissBatches.createdByName,
      createdAt: tissBatches.createdAt,
    })
    .from(tissBatches)
    .where(and(eq(tissBatches.id, id), tenantFilter(user, tissBatches.companyId, tissBatches.clinicId)))
    .limit(1);
  const bt = rows[0];
  if (!bt) notFound();

  const guides = await db
    .select({
      id: tissGuides.id,
      number: tissGuides.number,
      totalCents: tissGuides.totalCents,
      settledCents: tissGuides.settledCents,
      patientName: patients.name,
    })
    .from(tissGuides)
    .leftJoin(patients, eq(tissGuides.patientId, patients.id))
    .where(and(eq(tissGuides.batchId, bt.id), tenantFilter(user, tissGuides.companyId, tissGuides.clinicId)))
    .orderBy(asc(tissGuides.number));

  const isSettled = bt.status === "settled";
  const canSettle = isManagement && (bt.status === "open" || bt.status === "sent");
  const glosa = isSettled ? bt.totalCents - bt.settledCents : 0;

  return (
    <div data-batch-detail data-batch-status={bt.status} className="stagger">
      <PageHeader backHref="/financeiro/lotes" backLabel="Voltar aos lotes" title={`Lote nº ${bt.number}`} subtitle={`${bt.insurerName ?? ""} · ${bt.guideCount} guia(s)`}>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className={`badge ${statusBadge[bt.status] ?? "badge-muted"}`} data-batch-badge><span className="dot" /> {statusLabel[bt.status] ?? bt.status}</span>
      </div>

      {err === "estado" ? (
        <div className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn" role="alert" data-batch-error>
          O lote mudou de estado antes da ação (por exemplo, já foi conciliado ou cancelado). Nada foi alterado; atualizamos a tela.
        </div>
      ) : err === "valor" ? (
        <div className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn" role="alert" data-batch-error>
          Há um valor pago inválido em alguma guia. Informe um número maior ou igual a zero (use ponto ou vírgula no decimal), ou deixe o campo em branco para pagamento integral. Nada foi conciliado.
        </div>
      ) : null}

      <div className="stagger-cards mb-5 grid gap-3 sm:grid-cols-3">
        <div className="card card-pad"><p className="text-xs text-faint">Faturado</p><p className="text-xl font-semibold text-ink" data-batch-billed>{brl(bt.totalCents)}</p></div>
        <div className="card card-pad"><p className="text-xs text-faint">Pago</p><p className="text-xl font-semibold text-ink" data-batch-paid>{isSettled ? brl(bt.settledCents) : "—"}</p></div>
        <div className="card card-pad"><p className="text-xs text-faint">Glosa</p><p className="text-xl font-semibold text-ink" data-batch-glosa>{isSettled ? brl(glosa) : "—"}</p></div>
      </div>

      <div className="card card-pad">
        <h2 className="section-title mb-3">Guias do lote</h2>
        <form action={settleBatch} data-batch-settle-form>
          <input type="hidden" name="id" value={bt.id} />
          <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-sm" data-batch-guides>
            <thead>
              <tr className="border-b border-line text-left text-xs text-faint">
                <th className="px-2 py-2">Nº</th>
                <th className="px-2 py-2">Paciente</th>
                <th className="px-2 py-2">Faturado</th>
                <th className="px-2 py-2">{canSettle ? "Pago (R$)" : "Pago"}</th>
              </tr>
            </thead>
            <tbody>
              {guides.map((g) => (
                <tr key={g.id} className="border-b border-line last:border-0" data-batch-guide>
                  <td className="px-2 py-2"><Link href={`/financeiro/guias/${g.id}`} className="link">{g.number}</Link></td>
                  <td className="px-2 py-2 text-ink">{g.patientName ?? "—"}</td>
                  <td className="px-2 py-2 text-ink">{brl(g.totalCents)}</td>
                  <td className="px-2 py-2">
                    {canSettle ? (
                      <input name={`paid_${g.id}`} type="number" min={0} step="0.01" defaultValue={(g.totalCents / 100).toFixed(2)} aria-label={`Valor pago da guia ${g.number}`} className="input input-sm w-28" data-batch-guide-paid data-billed={g.totalCents} />
                    ) : (
                      <span className="text-ink" data-batch-guide-paid-value>{g.settledCents == null ? "—" : brl(g.settledCents)}</span>
                    )}
                  </td>
                </tr>
              ))}
              {guides.length === 0 ? <tr><td colSpan={4} className="px-2 py-3 text-muted">Sem guias.</td></tr> : null}
            </tbody>
          </table>
          </div>

          {canSettle ? (
            <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
              <ConfirmSettleButton />
              <span className="text-xs text-faint">Informe o valor pago por guia (ou deixe o faturado para pagamento integral). A diferença vira glosa.</span>
            </div>
          ) : null}
        </form>

        {isManagement && bt.status !== "settled" && bt.status !== "cancelled" ? (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
            {bt.status === "open" ? (
              <form action={markBatchSent}>
                <input type="hidden" name="id" value={bt.id} />
                <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Enviando..." data-batch-send>Marcar como enviado</SubmitButton>
              </form>
            ) : null}
            <ConfirmSubmitButton
              action={cancelBatch}
              fields={{ id: bt.id }}
              triggerLabel="Cancelar lote"
              triggerClassName="btn btn-sm btn-outline"
              triggerProps={{ "data-batch-cancel": "" }}
              danger={false}
              title="Cancelar este lote?"
              description={<>O lote <strong>{bt.number}</strong> passa a Cancelado e as {bt.guideCount} guia(s) voltam a ficar livres para outro lote. O registro é mantido.</>}
              confirmLabel="Cancelar lote"
              cancelLabel="Voltar"
              successMessage="Lote cancelado."
            />
            <span className="text-xs text-faint">A transmissão eletrônica ao convênio entra com as credenciais da operadora.</span>
          </div>
        ) : null}
      </div>

      <p className="mt-4 text-xs text-faint">Produzido por {bt.createdByName ?? "—"} · {bt.createdAt.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })}{bt.settledAt ? ` · conciliado em ${bt.settledAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}` : ""}</p>
    </div>
  );
}
