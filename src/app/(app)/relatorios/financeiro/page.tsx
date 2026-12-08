import Link from "next/link";
import { and, eq, gte, isNull } from "drizzle-orm";
import { db } from "@/db";
import { payments, clinics as clinicsTable } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { recordRecent } from "@/lib/reports-server";
import { rangeToDates, rangeLabel, isRange, reportHref } from "@/lib/reports";
import { brl, paymentMethodLabel } from "@/lib/format";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Receita e recebimentos" };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);
const OPEN_STATUS = ["pending", "sent", "awaiting", "partially_paid"];

type SP = { range?: string; clinic?: string };

export default async function FinanceiroReportPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "finance.view");
  await recordRecent(user, "financeiro-receita");
  const { range: rangeP, clinic: clinicP } = await searchParams;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, partial } = rangeToDates(range);

  const clinicFilter = user.clinicId ? null : clinicP || null;
  const conds = [tenantFilter(user, payments.companyId, payments.clinicId)];
  if (clinicFilter) conds.push(eq(payments.clinicId, clinicFilter));
  if (start) conds.push(gte(payments.createdAt, start));

  const rows = await db
    .select({
      amount: payments.amountCents,
      paid: payments.amountPaidCents,
      refunded: payments.amountRefundedCents,
      method: payments.method,
      status: payments.status,
      dueDate: payments.dueDate,
      settlementId: payments.settlementId,
    })
    .from(payments)
    .where(and(...conds));

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const daysPastDue = (due: string | null) => (due ? Math.floor((today.getTime() - new Date(`${due}T00:00:00`).getTime()) / 86400000) : 0);

  let received = 0, refunded = 0, open = 0, reconciled = 0;
  const byMethod = new Map<string, number>();
  const aging = { d7: 0, d30: 0, d30plus: 0 };
  let overdue = 0;
  for (const r of rows) {
    received += r.paid;
    refunded += r.refunded;
    if (r.paid > 0) byMethod.set(r.method, (byMethod.get(r.method) ?? 0) + r.paid);
    if (r.paid > 0 && r.settlementId) reconciled += r.paid;
    const isOpen = OPEN_STATUS.includes(r.status);
    if (isOpen) {
      const bal = Math.max(0, r.amount - r.paid);
      open += bal;
      const dp = daysPastDue(r.dueDate);
      if (dp > 0) {
        overdue += bal;
        if (dp <= 7) aging.d7 += bal;
        else if (dp <= 30) aging.d30 += bal;
        else aging.d30plus += bal;
      }
    }
  }
  const net = received - refunded;
  const unreconciled = received - reconciled;
  const methods = [...byMethod.entries()].sort((a, b) => b[1] - a[1]);

  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));
  const drill = (status: string) => `/financeiro?status=${status}`;

  return (
    <div>
      <PageHeader title="Receita e recebimentos" subtitle="Dinheiro que entrou, o que ainda falta e a saúde da cobrança. Sempre em reais.">
        <div className="flex items-center gap-2">
          <a href={`/relatorios/financeiro/export${buildQs({ range, clinic: clinicFilter })}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {/* Período + clínica */}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="opacity-50">Período:</span>
        {["7d", "30d", "90d", "mtd", "ytd", "all"].map((k) => (
          <Link key={k} href={reportHref("/relatorios/financeiro", k, clinicFilter)} className={`rounded px-2 py-0.5 ${range === k ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{rangeLabel(k)}</Link>
        ))}
        {!user.clinicId && clinicList.length > 0 && (
          <>
            <span className="ml-2 opacity-50">Clínica:</span>
            <Link href={reportHref("/relatorios/financeiro", range, null)} className={`rounded px-2 py-0.5 ${!clinicFilter ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>Todas</Link>
            {clinicList.map((c) => (
              <Link key={c.id} href={reportHref("/relatorios/financeiro", range, c.id)} className={`rounded px-2 py-0.5 ${clinicFilter === c.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{c.name}</Link>
            ))}
          </>
        )}
      </div>

      <p className="mb-4 text-xs opacity-60">
        {rangeLabel(range)} · fuso de Brasília · regime de caixa (o recebido conta quando o pagamento entra); cobranças emitidas no período.
        {partial && <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-amber-800">período em curso (parcial)</span>}
      </p>

      {/* Destaques */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Recebido (líquido)" value={brl(net)} href={drill("paid")} />
        <Stat label="A receber" value={brl(open)} href={drill("pending")} />
        <Stat label="Em atraso" value={brl(overdue)} href={drill("overdue")} tone={overdue > 0 ? "danger" : undefined} />
        <Stat label="Estornos" value={brl(refunded)} href={drill("refunded")} />
      </div>

      {/* Mix de meios de pagamento */}
      <div className="card mt-5 p-5">
        <h2 className="text-sm font-medium">Meios de pagamento (do recebido)</h2>
        {methods.length === 0 ? (
          <p className="mt-2 text-xs opacity-60">Nenhum recebimento no período.</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {methods.map(([m, v]) => (
              <li key={m}>
                <div className="flex items-center justify-between text-sm">
                  <span>{paymentMethodLabel[m] ?? m}</span>
                  <span className="tabular-nums"><span className="font-semibold">{brl(v)}</span><span className="ml-2 text-xs opacity-60">{pct(v, received)}%</span></span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-black/5"><div className="h-full rounded-full bg-brand" style={{ width: `${pct(v, received)}%` }} /></div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Inadimplência por idade */}
      <div className="card mt-4 p-5">
        <h2 className="text-sm font-medium">Em atraso por idade</h2>
        <p className="mt-1 text-xs opacity-60">Saldo em aberto vencido, por quanto tempo está vencido.</p>
        <div className="mt-3 grid grid-cols-3 gap-3 text-sm">
          <AgeCell label="1 a 7 dias" value={brl(aging.d7)} />
          <AgeCell label="8 a 30 dias" value={brl(aging.d30)} />
          <AgeCell label="mais de 30 dias" value={brl(aging.d30plus)} />
        </div>
      </div>

      {/* Conciliação */}
      <div className="card mt-4 p-5">
        <h2 className="text-sm font-medium">Conciliação com o provedor</h2>
        <div className="mt-3 flex flex-wrap items-center gap-6 text-sm">
          <div><p className="text-xs opacity-60">Conciliado</p><p className="mt-0.5 font-semibold tabular-nums">{brl(reconciled)}</p></div>
          <div><p className="text-xs opacity-60">A conciliar</p><p className="mt-0.5 font-semibold tabular-nums">{brl(unreconciled)}</p></div>
          <Link href="/financeiro/contas" className="ml-auto inline-flex items-center gap-1 text-brand hover:underline">Ir para conciliação <IconArrowRight className="h-4 w-4" /></Link>
        </div>
      </div>

      <Link href="/financeiro" className="mt-4 inline-flex items-center gap-1 text-sm text-brand hover:underline">
        Ver todas as cobranças <IconArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function Stat({ label, value, href, tone }: { label: string; value: string; href: string; tone?: "danger" }) {
  return (
    <Link href={href} className="card p-4 hover:bg-black/[0.02]">
      <p className="text-xs opacity-60">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${tone === "danger" ? "text-red-700" : ""}`}>{value}</p>
    </Link>
  );
}
function AgeCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-black/10 p-3">
      <p className="text-xs opacity-60">{label}</p>
      <p className="mt-1 font-semibold tabular-nums">{value}</p>
    </div>
  );
}
function buildQs(o: { range: string; clinic: string | null }): string {
  const p = new URLSearchParams();
  if (o.range) p.set("range", o.range);
  if (o.clinic) p.set("clinic", o.clinic);
  const s = p.toString();
  return s ? `?${s}` : "";
}
