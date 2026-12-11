"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { IconChevron } from "@/components/icons";

/**
 * Day navigator for the agenda: previous / next day, a "Hoje" shortcut, and a
 * native date picker that jumps straight to the chosen day. Lets the clinic
 * actually view and book on any day, not only today.
 */
export default function DateNav({
  date,
  prev,
  next,
  today,
  isToday,
  view = "day",
}: {
  date: string; // YYYY-MM-DD currently shown
  prev: string;
  next: string;
  today: string;
  isToday: boolean;
  view?: "day" | "week" | "professional";
}) {
  const router = useRouter();
  const vq = view === "day" ? "" : `&view=${view}`;
  const stepLabel = view === "week" ? "semana" : "dia";

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link href={`/agenda?date=${prev}${vq}`} className="btn btn-sm btn-outline" aria-label={`${view === "week" ? "Semana" : "Dia"} anterior`}>
        <IconChevron className="h-4 w-4 rotate-180" />
      </Link>
      <Link href={`/agenda?date=${next}${vq}`} className="btn btn-sm btn-outline" aria-label={`Próximo(a) ${stepLabel}`}>
        <IconChevron className="h-4 w-4" />
      </Link>
      <Link
        href={`/agenda?date=${today}${vq}`}
        aria-disabled={isToday}
        className={`btn btn-sm ${isToday ? "btn-outline pointer-events-none opacity-50" : "btn-outline"}`}
      >
        Hoje
      </Link>
      <input
        type="date"
        value={date}
        onChange={(e) => {
          if (e.target.value) router.push(`/agenda?date=${e.target.value}${vq}`);
        }}
        className="input w-auto"
        aria-label="Escolher data"
      />
    </div>
  );
}
