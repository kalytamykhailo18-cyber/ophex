import Link from "next/link";
import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { getBillingSummary, getDunningQueue, getRecentInvoices } from "@/lib/platform/billing-server";
import { INVOICE_LABEL, INVOICE_BADGE, dunningLabel } from "@/lib/platform/billing";
import { recordFailedPayment, resolveDunning } from "@/lib/platform/billing-actions";
import { PLANS } from "@/lib/billing";
import { brl } from "@/lib/format";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Faturamento — Ophex" };

function pct(n: number): string {
  return `${(n * 100).toFixed(0)}%`;
}
function fmtDate(d: Date | null): string {
  return d ? d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" }) : "—";
}

export default async function FaturamentoPage() {
  const op = await requireOperator();
  if (!canOp(op.role, "billing.manage")) redirect("/operador");

  const [summary, dunning, recent] = await Promise.all([getBillingSummary(), getDunningQueue(), getRecentInvoices()]);

  return (
    <div className="stagger mx-auto max-w-4xl">
      <div className="mb-5">
        <h1 className="text-lg font-semibold text-ink">Faturamento da plataforma</h1>
        <p className="text-sm text-muted">A receita que a plataforma cobra das clínicas. Assinaturas, faturas, inadimplência e MRR.</p>
      </div>

      <div className="stagger-cards grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" data-summary>
        <Tile label="MRR" value={brl(summary.mrrCents)} />
        <Tile label="Ativas" value={String(summary.counts.active)} />
        <Tile label="Em teste" value={String(summary.counts.trialing)} />
        <Tile label="Em atraso" value={String(summary.counts.pastDue)} />
        <Tile label="Churn" value={pct(summary.churnRate)} />
        <Tile label="Em aberto" value={brl(summary.outstandingCents)} />
      </div>

      {/* Fila de inadimplência (dunning) */}
      <section className="card card-pad mt-5" data-dunning>
        <h2 className="mb-2 text-sm font-semibold">Inadimplência</h2>
        {dunning.length === 0 ? (
          <p className="text-sm text-muted">Nenhum inquilino em atraso. Tudo em dia.</p>
        ) : (
          <ul className="stagger-cards space-y-2">
            {dunning.map((d) => (
              <li key={d.companyId} data-dunning-row={d.companyId} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-0 last:pb-0">
                <div className="min-w-0">
                  <Link href={`/operador/faturamento/${d.companyId}`} className="link text-sm font-medium">{d.name}</Link>
                  <div className="text-xs text-faint">{d.plan ? PLANS[d.plan].name : "—"} · {brl(d.netCents)}/mês · {dunningLabel(d.dunningStage)} · desde {fmtDate(d.pastDueSince)}</div>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <form action={recordFailedPayment}><input type="hidden" name="companyId" value={d.companyId} /><SubmitButton className="btn btn-xs btn-danger-ghost" pendingLabel="Avançando...">Avançar cobrança</SubmitButton></form>
                  <form action={resolveDunning}><input type="hidden" name="companyId" value={d.companyId} /><SubmitButton className="btn btn-xs btn-outline" pendingLabel="Resolvendo...">Resolver</SubmitButton></form>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Faturas recentes */}
      <section className="card card-pad mt-5" data-invoices>
        <h2 className="mb-2 text-sm font-semibold">Faturas recentes</h2>
        {recent.length === 0 ? (
          <p className="text-sm text-muted">Nenhuma fatura ainda.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm">
              <thead><tr className="text-left text-xs text-muted"><th className="p-2 font-medium">Clínica</th><th className="p-2 font-medium">Referência</th><th className="p-2 font-medium">Valor</th><th className="p-2 font-medium">Situação</th><th className="p-2 font-medium">Emitida</th></tr></thead>
              <tbody className="stagger-cards">
                {recent.map((i) => (
                  <tr key={i.id} className="border-t border-line">
                    <td className="p-2"><Link href={`/operador/faturamento/${i.companyId}`} className="link">{i.companyName}</Link></td>
                    <td className="p-2 text-muted">{i.reference}</td>
                    <td className="p-2 text-muted">{brl(i.amountCents)}</td>
                    <td className="p-2"><span className={`badge ${INVOICE_BADGE[i.status] ?? "badge-muted"}`}>{INVOICE_LABEL[i.status] ?? i.status}</span></td>
                    <td className="p-2 text-faint">{fmtDate(i.issuedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="card card-pad">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{label}</div>
      <div className="mt-1 text-sm font-semibold text-ink">{value}</div>
    </div>
  );
}
