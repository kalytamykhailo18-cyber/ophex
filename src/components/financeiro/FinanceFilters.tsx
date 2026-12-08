"use client";

import { useRouter } from "next/navigation";

const STATUS = [
  { value: "all", label: "Todos os status" },
  { value: "pending", label: "Pendentes" },
  { value: "overdue", label: "Vencidas" },
  { value: "paid", label: "Pagas" },
  { value: "refunded", label: "Estornadas" },
  { value: "canceled", label: "Canceladas" },
];
const PERIOD = [
  { value: "all", label: "Todo o período" },
  { value: "month", label: "Este mês" },
  { value: "last", label: "Mês passado" },
];

/**
 * Status + period filters for the finance list. Updates the URL query so the
 * server re-queries; the summary cards stay all-time, only the table narrows.
 */
export default function FinanceFilters({ status, period }: { status: string; period: string }) {
  const router = useRouter();

  function go(next: { status?: string; period?: string }) {
    const s = next.status ?? status;
    const p = next.period ?? period;
    const params = new URLSearchParams();
    if (s && s !== "all") params.set("status", s);
    if (p && p !== "all") params.set("period", p);
    const qs = params.toString();
    router.push(qs ? `/financeiro?${qs}` : "/financeiro");
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <select value={status} onChange={(e) => go({ status: e.target.value })} className="select w-auto" aria-label="Filtrar por status">
        {STATUS.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <select value={period} onChange={(e) => go({ period: e.target.value })} className="select w-auto" aria-label="Filtrar por período">
        {PERIOD.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
    </div>
  );
}
