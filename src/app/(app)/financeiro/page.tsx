import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { payments, patients } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { brl, paymentMethodLabel, paymentStatusLabel, paymentStatusBadge } from "@/lib/format";
import { markPaid } from "@/lib/actions/payments";
import PaymentForm from "@/components/PaymentForm";
import FinanceFilters from "@/components/financeiro/FinanceFilters";
import PageHeader from "@/components/PageHeader";
import { IconWallet, IconClock, IconCheck, IconArrowRight } from "@/components/icons";

function startOfMonth(d: Date, offset = 0) {
  return new Date(d.getFullYear(), d.getMonth() + offset, 1);
}

export default async function FinanceiroPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; period?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  const { status: statusParam, period: periodParam } = await searchParams;
  const status = ["pending", "overdue", "paid", "canceled", "refunded"].includes(statusParam ?? "") ? statusParam! : "all";
  const period = ["month", "last"].includes(periodParam ?? "") ? periodParam! : "all";

  const [rows, patientOpts] = await Promise.all([
    db
      .select({
        id: payments.id,
        description: payments.description,
        amountCents: payments.amountCents,
        method: payments.method,
        status: payments.status,
        dueDate: payments.dueDate,
        createdAt: payments.createdAt,
        appointmentId: payments.appointmentId,
        patientName: patients.name,
      })
      .from(payments)
      .leftJoin(patients, eq(payments.patientId, patients.id))
      .where(tenantFilter(user, payments.companyId, payments.clinicId))
      .orderBy(desc(payments.createdAt)),
    db
      .select({ id: patients.id, name: patients.name })
      .from(patients)
      .where(tenantFilter(user, patients.companyId, patients.clinicId))
      .orderBy(patients.name),
  ]);

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const isOverdue = (p: (typeof rows)[number]) =>
    p.status === "pending" && p.dueDate != null && new Date(`${p.dueDate}T00:00:00`) < today;

  // Summary (all-time clinic position).
  const received = rows.filter((p) => p.status === "paid").reduce((s, p) => s + p.amountCents, 0);
  const pending = rows.filter((p) => p.status === "pending").reduce((s, p) => s + p.amountCents, 0);
  const overdue = rows.filter(isOverdue).reduce((s, p) => s + p.amountCents, 0);
  const refunded = rows.filter((p) => p.status === "refunded").reduce((s, p) => s + p.amountCents, 0);

  // Table filters.
  const monthStart = startOfMonth(today);
  const lastMonthStart = startOfMonth(today, -1);
  const list = rows.filter((p) => {
    if (status === "overdue" && !isOverdue(p)) return false;
    if (status !== "overdue" && status !== "all" && p.status !== status) return false;
    if (period === "month" && p.createdAt < monthStart) return false;
    if (period === "last" && (p.createdAt < lastMonthStart || p.createdAt >= monthStart)) return false;
    return true;
  });
  const listTotal = list.reduce((s, p) => s + p.amountCents, 0);

  const fmtDue = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });

  return (
    <div>
      <PageHeader title="Financeiro" subtitle="Cobranças e recebimentos da clínica." />

      <div className="stagger grid grid-cols-2 gap-4 lg:grid-cols-4">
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
        <div className="card card-pad">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-danger-50 text-danger"><IconClock className="h-5 w-5" /></span>
            <div>
              <div className="font-display text-2xl font-bold text-danger">{brl(overdue)}</div>
              <div className="text-sm text-muted">Vencido</div>
            </div>
          </div>
        </div>
        <div className="card card-pad">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-surface-2 text-muted"><IconWallet className="h-5 w-5" /></span>
            <div>
              <div className="font-display text-2xl font-bold text-ink">{brl(refunded)}</div>
              <div className="text-sm text-muted">Estornado</div>
            </div>
          </div>
        </div>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {rows.length > 0 ? <FinanceFilters status={status} period={period} /> : null}

          {rows.length === 0 ? (
            <div className="empty">
              <IconWallet className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhuma cobrança ainda</p>
              <p className="mt-1 text-xs text-muted">Registre a primeira cobrança no formulário ao lado.</p>
            </div>
          ) : list.length === 0 ? (
            <div className="empty">
              <IconWallet className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhuma cobrança neste filtro</p>
              <p className="mt-1 text-xs text-muted">Ajuste o status ou o período.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="w-full">
                <thead className="t-head">
                  <tr>
                    <th>Descrição</th>
                    <th>Vencimento</th>
                    <th>Valor</th>
                    <th>Status</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => {
                    const over = isOverdue(p);
                    return (
                      <tr key={p.id} className="t-row">
                        <td>
                          <div className="font-medium text-ink">{p.description}</div>
                          <div className="text-xs text-faint">{p.patientName ?? "—"} · {paymentMethodLabel[p.method]}{p.appointmentId ? " · vinculada a consulta" : ""}</div>
                        </td>
                        <td className={`text-sm ${over ? "font-semibold text-danger" : "text-muted"}`}>
                          {p.dueDate ? fmtDue(p.dueDate) : "—"}
                        </td>
                        <td className="font-semibold text-ink">{brl(p.amountCents)}</td>
                        <td>
                          {over ? (
                            <span className="badge badge-danger"><span className="dot" /> Vencida</span>
                          ) : (
                            <span className={`badge ${paymentStatusBadge[p.status] ?? "badge-muted"}`}>{paymentStatusLabel[p.status] ?? p.status}</span>
                          )}
                        </td>
                        <td className="text-right">
                          <div className="flex items-center justify-end gap-2">
                            {p.status === "pending" ? (
                              <form action={markPaid}>
                                <input type="hidden" name="id" value={p.id} />
                                <button className="btn btn-sm btn-outline"><IconCheck className="h-4 w-4" /> Marcar pago</button>
                              </form>
                            ) : null}
                            <Link href={`/financeiro/${p.id}`} className="btn btn-sm btn-ghost">Detalhes <IconArrowRight className="h-4 w-4" /></Link>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t border-line bg-surface-2 text-sm">
                    <td className="px-4 py-3 font-medium text-muted" colSpan={2}>
                      {list.length} {list.length === 1 ? "cobrança" : "cobranças"}
                    </td>
                    <td className="px-4 py-3 font-bold text-ink">{brl(listTotal)}</td>
                    <td colSpan={2} />
                  </tr>
                </tfoot>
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
