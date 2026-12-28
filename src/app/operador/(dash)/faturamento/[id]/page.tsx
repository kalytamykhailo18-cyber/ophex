import BackButton from "@/components/BackButton";
import { notFound, redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { getTenantBilling } from "@/lib/platform/billing-server";
import { INVOICE_LABEL, INVOICE_BADGE, dunningLabel } from "@/lib/platform/billing";
import { retryInvoice, applyCredit, recordFailedPayment, resolveDunning } from "@/lib/platform/billing-actions";
import { subStatusLabel, subStatusBadge } from "@/lib/billing";
import { brl } from "@/lib/format";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Faturamento do inquilino — Ophex" };

type SP = { saved?: string; err?: string };

const SAVED: Record<string, string> = {
  retry: "Fatura recobrada e marcada como paga.",
  credit: "Crédito aplicado.",
  dunning: "Falha de pagamento registrada.",
  suspend: "Inquilino suspenso por inadimplência.",
  resolve: "Inadimplência resolvida.",
};
const ERR: Record<string, string> = {
  motivo: "Informe o motivo do crédito.",
  semassinatura: "Este inquilino ainda não tem assinatura.",
};

function fmtDate(d: Date): string {
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
}

export default async function TenantBillingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const op = await requireOperator();
  if (!canOp(op.role, "billing.manage")) redirect("/operador");
  const { id } = await params;
  const sp = await searchParams;
  const t = await getTenantBilling(id);
  if (!t) notFound();

  const pastDue = t.status === "past_due";

  return (
    <div className="stagger mx-auto max-w-2xl">
      <BackButton fallbackHref="/operador/faturamento" label="Faturamento" className="link inline-flex items-center gap-1 text-sm font-medium" />

      <div className="mt-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-ink" data-tenant-name>{t.name}</h1>
          <p className="text-xs text-faint">{t.planName ?? "Sem plano"} · {brl(t.netCents)}/mês{t.discountCents > 0 ? ` (desconto de ${brl(t.discountCents)})` : ""}</p>
        </div>
        <span className={`badge ${subStatusBadge[t.status] ?? "badge-muted"}`} data-status={t.status}>{subStatusLabel[t.status] ?? t.status}</span>
      </div>

      {sp.saved && SAVED[sp.saved] && <div className="anim-field mt-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">{SAVED[sp.saved]}</div>}
      {sp.err && ERR[sp.err] && <div className="anim-field mt-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">{ERR[sp.err]}</div>}

      {pastDue && (
        <div className="anim-field mt-4 rounded-lg border border-danger/30 bg-danger-50/50 p-3 text-sm text-danger" data-dunning-state>
          Em atraso: {dunningLabel(t.dunningStage)}. O próximo passo {t.dunningStage >= 3 ? "suspende a conta" : "avança o aviso de cobrança"}.
        </div>
      )}

      {/* Cobrança / inadimplência */}
      <section className="card card-pad mt-4" data-action="dunning">
        <h2 className="mb-1 text-sm font-semibold">Cobrança</h2>
        <p className="mb-3 text-xs text-muted">Registrar uma falha avança a escada de cobrança; esgotada, a conta é suspensa. Resolver reativa e quita as faturas.</p>
        <div className="flex flex-wrap gap-2">
          <form action={recordFailedPayment}><input type="hidden" name="companyId" value={t.companyId} /><SubmitButton className="btn btn-sm btn-danger-ghost" pendingLabel="Registrando...">Registrar falha de pagamento</SubmitButton></form>
          {(pastDue || t.status === "suspended") && (
            <form action={resolveDunning}><input type="hidden" name="companyId" value={t.companyId} /><SubmitButton className="btn btn-sm btn-primary" pendingLabel="Resolvendo...">Resolver inadimplência</SubmitButton></form>
          )}
        </div>
      </section>

      {/* Crédito / desconto */}
      <section className="card card-pad mt-4" data-action="credit">
        <h2 className="mb-1 text-sm font-semibold">Crédito e desconto</h2>
        <p className="mb-3 text-xs text-muted">Aplica um desconto mensal (em centavos) na assinatura. Fica registrado com o motivo.</p>
        <form action={applyCredit} className="flex flex-wrap items-end gap-2" data-credit-form>
          <input type="hidden" name="companyId" value={t.companyId} />
          <label className="text-xs text-muted">Desconto (centavos)<input type="number" name="amountCents" defaultValue={t.discountCents} min={0} className="input input-sm mt-1 block w-32" /></label>
          <label className="text-xs text-muted">Motivo<input name="reason" placeholder="ex: cortesia de retenção" className="input input-sm mt-1 block w-56" /></label>
          <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Aplicando...">Aplicar</SubmitButton>
        </form>
      </section>

      {/* Faturas */}
      <section className="card card-pad mt-4" data-action="invoices">
        <h2 className="mb-2 text-sm font-semibold">Faturas</h2>
        {t.invoices.length === 0 ? (
          <p className="text-sm text-muted">Nenhuma fatura ainda.</p>
        ) : (
          <ul className="stagger-cards space-y-2">
            {t.invoices.map((i) => (
              <li key={i.id} data-invoice={i.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-0 last:pb-0">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-ink">{i.reference}</div>
                  <div className="text-xs text-faint">{brl(i.amountCents)} · emitida {fmtDate(i.issuedAt)}</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className={`badge ${INVOICE_BADGE[i.status] ?? "badge-muted"}`}>{INVOICE_LABEL[i.status] ?? i.status}</span>
                  {(i.status === "open" || i.status === "failed") && (
                    <form action={retryInvoice}><input type="hidden" name="invoiceId" value={i.id} /><SubmitButton className="btn btn-xs btn-outline" pendingLabel="Recobrando...">Recobrar</SubmitButton></form>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
