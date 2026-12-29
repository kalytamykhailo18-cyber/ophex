"use client";

import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import { useTransition, type ReactNode } from "react";
import { IconChevron } from "@/components/icons";
import { Spinner } from "@/components/ui/SubmitButton";
import LinkPending from "@/components/ui/LinkPending";

/**
 * Day navigator for the agenda: previous / next day, a "Hoje" shortcut, and a
 * native date picker that jumps straight to the chosen day. Lets the clinic
 * actually view and book on any day, not only today.
 *
 * Cada passo navega para outro dia (re-consulta do servidor): mostramos
 * carregando no próprio controle clicado para não parecer travado (§141).
 * `useLinkStatus` só vale dentro de um descendente do <Link>.
 */

// Troca o conteúdo do botão por um spinner enquanto a navegação daquele link
// está pendente (usado nos botões só-ícone de dia anterior/próximo).
function PendingIcon({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();
  return pending ? <Spinner className="h-4 w-4" /> : <>{children}</>;
}

export default function DateNav({
  date,
  prev,
  next,
  today,
  isToday,
  view = "day",
  extra = "",
}: {
  date: string; // YYYY-MM-DD currently shown
  prev: string;
  next: string;
  today: string;
  isToday: boolean;
  view?: "day" | "week" | "professional" | "grade";
  extra?: string; // querystring de filtros a preservar (ex.: "&prof=...")
}) {
  const router = useRouter();
  const [picking, startPicking] = useTransition();
  const vq = `${view === "day" ? "" : `&view=${view}`}${extra}`;
  const stepLabel = view === "week" ? "semana" : "dia";

  return (
    <div className="flex flex-wrap items-center gap-2" data-date-nav aria-busy={picking}>
      <Link href={`/agenda?date=${prev}${vq}`} className="btn btn-sm btn-outline" aria-label={`${view === "week" ? "Semana" : "Dia"} anterior`}>
        <PendingIcon><IconChevron className="h-4 w-4 rotate-180" /></PendingIcon>
      </Link>
      <Link href={`/agenda?date=${next}${vq}`} className="btn btn-sm btn-outline" aria-label={`Próximo(a) ${stepLabel}`}>
        <PendingIcon><IconChevron className="h-4 w-4" /></PendingIcon>
      </Link>
      {isToday ? (
        // Já estamos em "hoje": estado desabilitado honesto — fora da ordem de
        // tabulação e sem ação. Um <Link> com pointer-events-none ainda recebia
        // foco e Enter (parecia desabilitado mas operava), o que viola a regra de
        // affordance (estado desabilitado precisa ser real, não só visual).
        <span aria-disabled="true" className="btn btn-sm btn-outline cursor-default opacity-50">
          Hoje
        </span>
      ) : (
        <Link href={`/agenda?date=${today}${vq}`} className="btn btn-sm btn-outline">
          Hoje<LinkPending />
        </Link>
      )}
      <input
        type="date"
        value={date}
        disabled={picking}
        onChange={(e) => {
          if (e.target.value) startPicking(() => router.push(`/agenda?date=${e.target.value}${vq}`));
        }}
        className="input w-auto"
        aria-label="Escolher data"
      />
      {picking ? (
        <span className="inline-flex items-center gap-1 text-xs text-muted" data-date-nav-pending>
          <Spinner className="h-3.5 w-3.5" /> Carregando…
        </span>
      ) : null}
    </div>
  );
}
