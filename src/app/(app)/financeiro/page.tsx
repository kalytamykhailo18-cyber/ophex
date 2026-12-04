import { and, asc, desc, eq, sum } from "drizzle-orm";
import { db } from "@/db";
import { payments, patients } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { brl, paymentMethodLabel, paymentStatusLabel } from "@/lib/format";
import { setPaymentStatus } from "@/lib/actions/payments";
import PaymentForm from "@/components/PaymentForm";
import PageHeader from "@/components/PageHeader";
import { IconWallet, IconClock, IconCheck } from "@/components/icons";

const statusBadge: Record<string, string> = {
  paid: "badge-success",
  pending: "badge-warn",
  canceled: "badge-muted",
};

export default async function FinanceiroPage() {
  const user = await requireUser();

  const [list, paidAgg, pendAgg, patientOpts] = await Promise.all([
    db
      .select({
        id: payments.id,
        description: payments.description,
        amountCents: payments.amountCents,
        method: payments.method,
        status: payments.status,
        createdAt: payments.createdAt,
        patientName: patients.name,
      })
      .from(payments)
      .leftJoin(patients, eq(payments.patientId, patients.id))
      .where(tenantFilter(user, payments.companyId, payments.clinicId))
      .orderBy(desc(payments.createdAt)),
    db
      .select({ total: sum(payments.amountCents) })
      .from(payments)
      .where(and(tenantFilter(user, payments.companyId, payments.clinicId), eq(payments.status, "paid"))),
    db
      .select({ total: sum(payments.amountCents) })
      .from(payments)
      .where(and(tenantFilter(user, payments.companyId, payments.clinicId), eq(payments.status, "pending"))),
    db
      .select({ id: patients.id, name: patients.name })
      .from(patients)
      .where(tenantFilter(user, patients.companyId, patients.clinicId))
      .orderBy(asc(patients.name)),
  ]);

  const received = Number(paidAgg[0]?.total ?? 0);
  const pending = Number(pendAgg[0]?.total ?? 0);

  return (
    <div>
      <PageHeader title="Financeiro" subtitle="Cobranças e recebimentos da clínica." />

      <div className="stagger grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="card card-pad">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-success-50 text-success"><IconWallet className="h-5 w-5" /></span>
            <div>
              <div className="font-display text-2xl font-bold text-success">{brl(received)}</div>
              <div className="text-sm text-muted">Recebido</div>
            </div>
          </div>
        </div>
        <div className="card card-pad">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-warn-50 text-warn"><IconClock className="h-5 w-5" /></span>
            <div>
              <div className="font-display text-2xl font-bold text-warn">{brl(pending)}</div>
              <div className="text-sm text-muted">A receber</div>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {list.length === 0 ? (
            <div className="empty">
              <IconWallet className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhuma cobrança ainda</p>
              <p className="mt-1 text-xs text-muted">Registre a primeira cobrança no formulário ao lado.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="w-full">
                <thead className="t-head">
                  <tr>
                    <th>Descrição</th>
                    <th>Valor</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.id} className="t-row">
                      <td>
                        <div className="font-medium text-ink">{p.description}</div>
                        <div className="text-xs text-faint">{p.patientName ?? "—"} · {paymentMethodLabel[p.method]}</div>
                      </td>
                      <td className="font-semibold text-ink">{brl(p.amountCents)}</td>
                      <td><span className={`badge ${statusBadge[p.status]}`}>{paymentStatusLabel[p.status]}</span></td>
                      <td className="text-right">
                        {p.status === "pending" ? (
                          <form action={setPaymentStatus}>
                            <input type="hidden" name="id" value={p.id} />
                            <input type="hidden" name="status" value="paid" />
                            <button className="btn btn-sm btn-outline"><IconCheck className="h-4 w-4" /> Marcar pago</button>
                          </form>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="space-y-3">
          <PaymentForm patients={patientOpts} />
          <p className="rounded-xl border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-xs text-muted">
            Nesta demonstração a cobrança é registrada no sistema. A emissão real de PIX, boleto
            e cartão conecta a um provedor (Asaas, Mercado Pago ou Stripe) na fase de pagamentos.
          </p>
        </div>
      </div>
    </div>
  );
}
