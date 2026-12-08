"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import {
  addAvailabilityRule,
  addTimeBlock,
  deleteAvailabilityRule,
  setClinicRules,
  addHoliday,
  addRoom,
  type AvailState,
} from "@/lib/actions/availability";
import { IconCheck } from "@/components/icons";

const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const SLOTS = [15, 20, 30, 45, 60];

function Feedback({ state }: { state: AvailState }) {
  if (state?.error) return <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>;
  if (state?.ok) return <p className="flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success"><IconCheck className="h-4 w-4" /> Salvo.</p>;
  return null;
}

export function RuleForm({ doctorId }: { doctorId: string }) {
  const [state, action, pending] = useActionState<AvailState, FormData>(addAvailabilityRule, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);

  return (
    <form ref={ref} action={action} className="space-y-3">
      <input type="hidden" name="doctorId" value={doctorId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="r-weekday" className="label">Dia da semana</label>
          <select id="r-weekday" name="weekday" defaultValue="1" className="select">
            {WEEKDAYS.map((w, i) => (<option key={i} value={i}>{w}</option>))}
          </select>
        </div>
        <div>
          <label htmlFor="r-slot" className="label">Encaixe (min)</label>
          <select id="r-slot" name="slotMinutes" defaultValue="30" className="select">
            {SLOTS.map((s) => (<option key={s} value={s}>{s}</option>))}
          </select>
        </div>
        <div>
          <label htmlFor="r-start" className="label">Início</label>
          <input id="r-start" name="start" type="time" required defaultValue="09:00" className="input" />
        </div>
        <div>
          <label htmlFor="r-end" className="label">Fim</label>
          <input id="r-end" name="end" type="time" required defaultValue="12:00" className="input" />
        </div>
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className="btn btn-sm btn-primary">
        {pending ? "Salvando..." : "Adicionar janela"}
      </button>
    </form>
  );
}

export function BlockForm({ doctorId }: { doctorId: string }) {
  const [state, action, pending] = useActionState<AvailState, FormData>(addTimeBlock, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);

  return (
    <form ref={ref} action={action} className="space-y-3">
      <input type="hidden" name="doctorId" value={doctorId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="b-date" className="label">Data</label>
          <input id="b-date" name="date" type="date" required className="input" />
        </div>
        <div>
          <label htmlFor="b-reason" className="label">Motivo</label>
          <input id="b-reason" name="reason" type="text" placeholder="Opcional" className="input" />
        </div>
        <div>
          <label htmlFor="b-start" className="label">Início</label>
          <input id="b-start" name="start" type="time" required defaultValue="12:00" className="input" />
        </div>
        <div>
          <label htmlFor="b-end" className="label">Fim</label>
          <input id="b-end" name="end" type="time" required defaultValue="13:00" className="input" />
        </div>
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className="btn btn-sm btn-outline">
        {pending ? "Salvando..." : "Bloquear horário"}
      </button>
    </form>
  );
}

export function ClinicRulesForm({
  clinicId,
  horizonDays,
  minNoticeMinutes,
  bufferMinutes,
}: {
  clinicId: string;
  horizonDays: number;
  minNoticeMinutes: number;
  bufferMinutes: number;
}) {
  const [state, action, pending] = useActionState<AvailState, FormData>(setClinicRules, undefined);
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="clinicId" value={clinicId} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="c-horizon" className="label">Agendar até (dias à frente)</label>
          <input id="c-horizon" name="horizonDays" type="number" min={1} max={365} required defaultValue={horizonDays} className="input" />
        </div>
        <div>
          <label htmlFor="c-notice" className="label">Antecedência mínima (min)</label>
          <input id="c-notice" name="minNoticeMinutes" type="number" min={0} max={43200} required defaultValue={minNoticeMinutes} className="input" />
        </div>
        <div>
          <label htmlFor="c-buffer" className="label">Intervalo entre consultas (min)</label>
          <input id="c-buffer" name="bufferMinutes" type="number" min={0} max={240} required defaultValue={bufferMinutes} className="input" />
        </div>
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className="btn btn-sm btn-primary">
        {pending ? "Salvando..." : "Salvar regras"}
      </button>
    </form>
  );
}

export function HolidayForm({ clinicId }: { clinicId: string }) {
  const [state, action, pending] = useActionState<AvailState, FormData>(addHoliday, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  return (
    <form ref={ref} action={action} className="space-y-3">
      <input type="hidden" name="clinicId" value={clinicId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="h-date" className="label">Data</label>
          <input id="h-date" name="date" type="date" required className="input" />
        </div>
        <div>
          <label htmlFor="h-name" className="label">Nome</label>
          <input id="h-name" name="name" type="text" required placeholder="Ex.: Feriado municipal" className="input" />
        </div>
      </div>
      <Feedback state={state} />
      <button type="submit" disabled={pending} className="btn btn-sm btn-outline">
        {pending ? "Salvando..." : "Adicionar feriado"}
      </button>
    </form>
  );
}

export function RoomForm({ clinicId }: { clinicId: string }) {
  const [state, action, pending] = useActionState<AvailState, FormData>(addRoom, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  return (
    <form ref={ref} action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="clinicId" value={clinicId} />
      <div className="flex-1">
        <label htmlFor="room-name" className="label">Nova sala</label>
        <input id="room-name" name="name" type="text" required placeholder="Ex.: Consultório 1" className="input" />
      </div>
      <button type="submit" disabled={pending} className="btn btn-sm btn-outline">
        {pending ? "Salvando..." : "Adicionar"}
      </button>
      <div className="w-full"><Feedback state={state} /></div>
    </form>
  );
}

// Conflict-aware delete: a working-hours window that still holds future
// appointments asks for an explicit confirmation before it is removed, and the
// confirmation is submitted with force=1 (spec 14.8, never drop bookings silently).
export function RuleDeleteButton({ id, conflicts }: { id: string; conflicts: number }) {
  const [confirming, setConfirming] = useState(false);

  if (conflicts === 0) {
    return (
      <form action={deleteAvailabilityRule} className="inline">
        <input type="hidden" name="id" value={id} />
        <button type="submit" aria-label="Remover janela" className="text-faint hover:text-danger">×</button>
      </form>
    );
  }

  if (!confirming) {
    return (
      <button
        type="button"
        aria-label="Remover janela"
        title={`${conflicts} consulta(s) futura(s) usam esta janela`}
        onClick={() => setConfirming(true)}
        className="text-warn hover:text-danger"
      >
        ×
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="text-[11px] text-warn">{conflicts} consulta(s) futura(s)</span>
      <form action={deleteAvailabilityRule} className="inline">
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="force" value="1" />
        <button type="submit" className="text-[11px] font-medium text-danger hover:underline">Remover mesmo assim</button>
      </form>
      <button type="button" onClick={() => setConfirming(false)} className="text-[11px] text-faint hover:text-ink">Cancelar</button>
    </span>
  );
}
