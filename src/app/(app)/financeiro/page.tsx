import Link from "next/link";
import { and, asc, desc, eq, sum } from "drizzle-orm";
import { db } from "@/db";
import { payments, patients } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { brl, paymentMethodLabel, paymentStatusLabel } from "@/lib/format";
import { setPaymentStatus } from "@/lib/actions/payments";
import PaymentForm from "@/components/PaymentForm";

const statusCls: Record<string, string> = {
  paid: "bg-green-100 text-green-800",
  pending: "bg-amber-100 text-amber-800",
  canceled: "bg-slate-200 text-slate-600",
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
    <div className="mx-auto max-w-5xl">
      <h1 className="text-xl font-semibold text-slate-900">Financeiro</h1>
      <p className="mt-1 text-sm text-slate-500">Cobranças e recebimentos da clínica.</p>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-3xl font-semibold text-green-700">{brl(received)}</div>
          <div className="mt-1 text-sm text-slate-500">Recebido</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="text-3xl font-semibold text-amber-700">{brl(pending)}</div>
          <div className="mt-1 text-sm text-slate-500">A receber</div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {list.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              Nenhuma cobrança ainda.
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-medium">Descrição</th>
                    <th className="px-4 py-3 font-medium">Valor</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-4 py-3 font-medium"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {list.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-medium text-slate-800">{p.description}</div>
                        <div className="text-xs text-slate-400">
                          {p.patientName ?? "-"} · {paymentMethodLabel[p.method]}
                        </div>
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-800">{brl(p.amountCents)}</td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusCls[p.status]}`}>
                          {paymentStatusLabel[p.status]}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {p.status === "pending" ? (
                          <form action={setPaymentStatus}>
                            <input type="hidden" name="id" value={p.id} />
                            <input type="hidden" name="status" value="paid" />
                            <button className="rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100">
                              Marcar pago
                            </button>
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

        <div>
          <PaymentForm patients={patientOpts} />
          <p className="mt-3 text-xs text-slate-400">
            Nesta demonstração a cobrança é registrada no sistema. A emissão real de PIX,
            boleto e cartão conecta a um provedor (Asaas, Mercado Pago ou Stripe) na fase de
            pagamentos.
          </p>
          <Link href="/dashboard" className="mt-3 block text-xs text-slate-400 hover:text-slate-600">
            voltar ao painel
          </Link>
        </div>
      </div>
    </div>
  );
}
