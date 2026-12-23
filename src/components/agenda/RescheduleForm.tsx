"use client";

import { useActionState, useEffect, useRef } from "react";
import { rescheduleAppointment } from "@/lib/actions/appointments";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useToast } from "@/components/ui/Toast";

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
  const [state, action] = useActionState(rescheduleAppointment, undefined);
  const toast = useToast();
  const lastShown = useRef<typeof state>(undefined);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) toast.success(state.message ?? "Reagendado.");
    else if (state.error) toast.error(state.error);
  }, [state, toast]);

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
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando..." disabled={slots.length === 0}>
        Reagendar
      </SubmitButton>
    </form>
  );
}
