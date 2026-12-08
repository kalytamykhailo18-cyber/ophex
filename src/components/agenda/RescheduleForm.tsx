"use client";

import { useActionState } from "react";
import { rescheduleAppointment } from "@/lib/actions/appointments";
import { IconCheck } from "@/components/icons";

type Slot = { iso: string; label: string };
type Opt = { id: string; name: string };

// Reschedule picks from real free slots for the chosen day (computed server-side
// and passed in). The date itself is chosen with the GET form above this one.
export default function RescheduleForm({
  apptId,
  slots,
  rooms,
  currentRoomId,
  dateLabel,
}: {
  apptId: string;
  slots: Slot[];
  rooms: Opt[];
  currentRoomId: string | null;
  dateLabel: string;
}) {
  const [state, action, pending] = useActionState(rescheduleAppointment, undefined);

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="id" value={apptId} />
      <div>
        <label htmlFor="rs-slot" className="label">Novo horário — {dateLabel}</label>
        {slots.length === 0 ? (
          <p className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">Sem horários livres neste dia. Escolha outra data acima.</p>
        ) : (
          <select id="rs-slot" name="startsAt" required defaultValue="" className="select">
            <option value="" disabled>Selecione o horário</option>
            {slots.map((s) => (<option key={s.iso} value={s.iso}>{s.label}</option>))}
          </select>
        )}
      </div>
      {rooms.length > 0 ? (
        <div>
          <label htmlFor="rs-room" className="label">Sala</label>
          <select id="rs-room" name="roomId" defaultValue={currentRoomId ?? ""} className="select">
            <option value="">Sem sala</option>
            {rooms.map((r) => (<option key={r.id} value={r.id}>{r.name}</option>))}
          </select>
        </div>
      ) : null}
      {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      {state?.ok ? <p className="flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success"><IconCheck className="h-4 w-4" /> Reagendado.</p> : null}
      <button type="submit" disabled={pending || slots.length === 0} className="btn btn-sm btn-primary">
        {pending ? "Salvando..." : "Reagendar"}
      </button>
    </form>
  );
}
