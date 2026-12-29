"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/SubmitButton";
import type { ApptStatus } from "@/db/schema";

type Opt = { id: string; name: string };

// Barra de filtros da agenda (spec §376): filtrar por profissional, sala,
// serviço e situação. Cada mudança navega preservando data e visão. Server-
// driven (querystring) para a lista refletir no servidor, sem estado client.
export default function AgendaFilters({
  date,
  view,
  prof,
  room,
  service,
  status,
  doctors,
  rooms,
  services,
  statuses,
}: {
  date: string;
  view: string;
  prof?: string;
  room?: string;
  service?: string;
  status?: string;
  doctors: Opt[];
  rooms: Opt[];
  services: Opt[];
  statuses: { value: ApptStatus; label: string }[];
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const active = Boolean(prof || room || service || status);

  function go(next: Partial<Record<"prof" | "room" | "service" | "status", string>>) {
    const p = new URLSearchParams();
    p.set("date", date);
    if (view !== "day") p.set("view", view);
    const merged = { prof, room, service, status, ...next };
    if (merged.prof) p.set("prof", merged.prof);
    if (merged.room) p.set("room", merged.room);
    if (merged.service) p.set("service", merged.service);
    if (merged.status) p.set("status", merged.status);
    // Transition so the re-query shows a pending hint instead of looking frozen (§141).
    startTransition(() => router.push(`/agenda?${p.toString()}`));
  }

  const sel = "select select-sm w-auto min-w-[9rem]";

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" aria-busy={pending} data-agenda-filters>
      <span className="text-xs font-medium text-faint">Filtrar:</span>
      {doctors.length > 0 ? (
        <select aria-label="Filtrar por profissional" disabled={pending} className={sel} value={prof ?? ""} onChange={(e) => go({ prof: e.target.value })}>
          <option value="">Todos os profissionais</option>
          {doctors.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      ) : null}
      {services.length > 0 ? (
        <select aria-label="Filtrar por serviço" disabled={pending} className={sel} value={service ?? ""} onChange={(e) => go({ service: e.target.value })}>
          <option value="">Todos os serviços</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      ) : null}
      {rooms.length > 0 ? (
        <select aria-label="Filtrar por sala" disabled={pending} className={sel} value={room ?? ""} onChange={(e) => go({ room: e.target.value })}>
          <option value="">Todas as salas</option>
          {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
      ) : null}
      <select aria-label="Filtrar por situação" disabled={pending} className={sel} value={status ?? ""} onChange={(e) => go({ status: e.target.value })}>
        <option value="">Todas as situações</option>
        {statuses.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
      </select>
      {active ? (
        <button type="button" disabled={pending} onClick={() => go({ prof: "", room: "", service: "", status: "" })} className="btn btn-sm btn-ghost anim-field">
          Limpar filtros
        </button>
      ) : null}
      {pending ? (
        <span className="flex items-center gap-1.5 text-xs text-muted anim-field" role="status" data-agenda-filters-pending>
          <Spinner /> Atualizando…
        </span>
      ) : null}
    </div>
  );
}
