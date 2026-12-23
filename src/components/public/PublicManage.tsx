"use client";

import { useActionState, useEffect, useId, useState } from "react";
import { publicConfirm, publicCancel, publicReschedule } from "@/lib/actions/public-booking";
import { SubmitButton } from "@/components/ui/SubmitButton";

type Slot = { iso: string; label: string };

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function PublicManage({
  token,
  canConfirm,
  canCancel,
  canReschedule,
}: {
  token: string;
  canConfirm: boolean;
  canCancel: boolean;
  canReschedule: boolean;
}) {
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [openReschedule, setOpenReschedule] = useState(false);
  const rescheduleRegionId = useId();
  const [date, setDate] = useState(todayISO());
  const [slots, setSlots] = useState<Slot[]>([]);
  const [selected, setSelected] = useState("");
  const [loading, setLoading] = useState(false);
  const [rescheduleState, rescheduleAction, reschedulePending] = useActionState(publicReschedule, undefined);

  useEffect(() => {
    if (!openReschedule || !date) return;
    let active = true;
    setLoading(true);
    setSelected("");
    fetch(`/api/public/slots?token=${encodeURIComponent(token)}&date=${date}`)
      .then((r) => r.json())
      .then((d) => { if (active) setSlots(Array.isArray(d.slots) ? d.slots : []); })
      .catch(() => { if (active) setSlots([]); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token, date, openReschedule]);

  return (
    <div className="space-y-3">
      {canConfirm ? (
        <form action={publicConfirm}>
          <input type="hidden" name="token" value={token} />
          <SubmitButton className="btn btn-primary w-full py-3 text-base" pendingLabel="Confirmando...">Confirmar presença</SubmitButton>
        </form>
      ) : null}

      {canReschedule ? (
        <>
          <button
            type="button"
            onClick={() => setOpenReschedule((v) => !v)}
            aria-expanded={openReschedule}
            aria-controls={openReschedule ? rescheduleRegionId : undefined}
            className="btn btn-outline w-full"
          >
            {openReschedule ? "Fechar remarcação" : "Remarcar"}
          </button>
          {openReschedule ? (
            <form id={rescheduleRegionId} action={rescheduleAction} className="anim-pop origin-top space-y-3 rounded-lg border border-line p-3">
              <input type="hidden" name="token" value={token} />
              <input type="hidden" name="startsAt" value={selected} />
              <div>
                <label htmlFor="rs-date" className="mb-1 block text-sm font-medium text-ink">Novo dia</label>
                <input id="rs-date" type="date" value={date} min={todayISO()} onChange={(e) => setDate(e.target.value)} className="input w-full" />
              </div>
              {loading ? (
                <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">Carregando horários...</p>
              ) : slots.length === 0 ? (
                <p className="rounded-lg bg-surface-2 px-3 py-2 text-sm text-muted">Sem horários livres neste dia.</p>
              ) : (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {slots.map((s) => (
                    <button type="button" key={s.iso} onClick={() => setSelected(s.iso)} aria-pressed={selected === s.iso}
                      className={`rounded-lg border px-2 py-2 text-sm font-medium transition ${selected === s.iso ? "border-brand bg-brand text-white" : "border-line bg-surface text-ink hover:border-brand"}`}>
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
              {rescheduleState?.error ? <p className="anim-field rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{rescheduleState.error}</p> : null}
              <button type="submit" disabled={reschedulePending || !selected} className="btn btn-primary w-full">
                {reschedulePending ? "Remarcando..." : "Confirmar novo horário"}
              </button>
            </form>
          ) : null}
        </>
      ) : null}

      {canCancel ? (
        confirmingCancel ? (
          <div className="anim-pop origin-top space-y-2 rounded-lg border border-danger-100 bg-danger-50 p-3">
            <p className="text-sm text-danger">Deseja mesmo cancelar esta consulta?</p>
            <div className="flex gap-2">
              <form action={publicCancel} className="flex-1">
                <input type="hidden" name="token" value={token} />
                <SubmitButton className="btn btn-danger w-full" pendingLabel="Cancelando...">Sim, cancelar</SubmitButton>
              </form>
              <button type="button" onClick={() => setConfirmingCancel(false)} className="btn btn-outline flex-1">Voltar</button>
            </div>
          </div>
        ) : (
          <button type="button" onClick={() => setConfirmingCancel(true)} className="btn btn-danger-ghost w-full">Cancelar consulta</button>
        )
      ) : null}
    </div>
  );
}
