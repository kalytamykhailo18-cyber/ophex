"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/SubmitButton";

const STATUS = [
  { value: "all", label: "Todos os status" },
  { value: "open", label: "A receber (em aberto)" },
  { value: "pending", label: "Pendentes" },
  { value: "overdue", label: "Vencidas" },
  { value: "paid", label: "Pagas" },
  { value: "partially_paid", label: "Pagas parcialmente" },
  { value: "refunded", label: "Estornadas" },
  { value: "partially_refunded", label: "Estorno parcial" },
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
  const [pending, startTransition] = useTransition();

  function go(next: { status?: string; period?: string }) {
    const s = next.status ?? status;
    const p = next.period ?? period;
    const params = new URLSearchParams();
    if (s && s !== "all") params.set("status", s);
    if (p && p !== "all") params.set("period", p);
    const qs = params.toString();
    // Transition so the re-query shows a pending hint instead of looking frozen (§141).
    startTransition(() => router.push(qs ? `/financeiro?${qs}` : "/financeiro"));
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" aria-busy={pending} data-finance-filters>
      <select value={status} disabled={pending} onChange={(e) => go({ status: e.target.value })} className="select w-auto" aria-label="Filtrar por status">
        {STATUS.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      <select value={period} disabled={pending} onChange={(e) => go({ period: e.target.value })} className="select w-auto" aria-label="Filtrar por período">
        {PERIOD.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </select>
      {pending ? (
        <span className="flex items-center gap-1.5 text-xs text-muted anim-field" role="status" data-finance-filters-pending>
          <Spinner /> Atualizando…
        </span>
      ) : null}
    </div>
  );
}
