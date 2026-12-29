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
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FieldHint } from "@/components/ui/FieldHint";

const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const SLOTS = [15, 20, 30, 45, 60];

// Dispara um toast de sucesso/erro a cada retorno novo da action (compara a
// referência do state para não repetir). Sucesso usa uma mensagem descritiva.
function useResultToast(state: AvailState, successMessage: string) {
  const toast = useToast();
  const last = useRef<AvailState>(undefined);
  useEffect(() => {
    if (!state || state === last.current) return;
    last.current = state;
    if (state.ok) toast.success(successMessage);
    else if (state.error) toast.error(state.error);
  }, [state, toast, successMessage]);
}

export function RuleForm({ doctorId }: { doctorId: string }) {
  const [state, action] = useActionState<AvailState, FormData>(addAvailabilityRule, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  useResultToast(state, "Janela de atendimento adicionada.");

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
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Adicionar janela</SubmitButton>
    </form>
  );
}

export function BlockForm({ doctorId }: { doctorId: string }) {
  const [state, action] = useActionState<AvailState, FormData>(addTimeBlock, undefined);
  useResultToast(state, "Horário bloqueado.");

  // Campos controlados: o React 19 limpa um <form> não controlado ao concluir a
  // action, inclusive em erro — o que apagaria a data/horário quando pedimos a
  // confirmação "Bloquear mesmo assim". Mantendo o estado, o reenvio bloqueia
  // exatamente a mesma janela que a pessoa escolheu.
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [start, setStart] = useState("12:00");
  const [end, setEnd] = useState("13:00");
  const [force, setForce] = useState(false);
  useEffect(() => {
    if (state?.ok) { setDate(""); setReason(""); setStart("12:00"); setEnd("13:00"); setForce(false); }
  }, [state]);

  // Quando o bloqueio esbarra em consultas já marcadas, a action pede confirmação
  // explícita; revelamos a opção "Bloquear mesmo assim" para o reenvio.
  const needsForce = !!state?.error && /mesmo assim/i.test(state.error);

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="doctorId" value={doctorId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="b-date" className="label">Data</label>
          <input id="b-date" name="date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="input" />
        </div>
        <div>
          <label htmlFor="b-reason" className="label">Motivo</label>
          <input id="b-reason" name="reason" type="text" placeholder="Opcional" value={reason} onChange={(e) => setReason(e.target.value)} className="input" />
        </div>
        <div>
          <label htmlFor="b-start" className="label">Início</label>
          <input id="b-start" name="start" type="time" required value={start} onChange={(e) => setStart(e.target.value)} className="input" />
        </div>
        <div>
          <label htmlFor="b-end" className="label">Fim</label>
          <input id="b-end" name="end" type="time" required value={end} onChange={(e) => setEnd(e.target.value)} className="input" />
        </div>
      </div>
      {needsForce && (
        <label className="anim-field flex items-start gap-2 rounded-lg bg-warn-50 px-3 py-2 text-xs text-warn" data-block-force>
          <input type="checkbox" name="force" value="1" checked={force} onChange={(e) => setForce(e.target.checked)} className="mt-0.5" />
          <span>Há consultas dentro deste horário. Bloquear mesmo assim mantém as consultas marcadas; revise a agenda depois.</span>
        </label>
      )}
      <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Salvando...">Bloquear horário</SubmitButton>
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
  const [state, action] = useActionState<AvailState, FormData>(setClinicRules, undefined);
  useResultToast(state, "Regras de agendamento salvas.");
  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="clinicId" value={clinicId} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor="c-horizon" className="label">
            Agendar até (dias à frente)
            <FieldHint label="Agendar até">
              Até quantos dias no futuro um horário pode ser marcado. Ex.: 60 significa que a agenda online só oferece vagas nos próximos 60 dias.
            </FieldHint>
          </label>
          <input id="c-horizon" name="horizonDays" type="number" min={1} max={365} required defaultValue={horizonDays} className="input" />
        </div>
        <div>
          <label htmlFor="c-notice" className="label">
            Antecedência mínima (min)
            <FieldHint label="Antecedência mínima">
              Tempo mínimo entre agora e o início da consulta para que o horário ainda apareça como livre. Ex.: 120 evita marcações para as próximas 2 horas.
            </FieldHint>
          </label>
          <input id="c-notice" name="minNoticeMinutes" type="number" min={0} max={43200} required defaultValue={minNoticeMinutes} className="input" />
        </div>
        <div>
          <label htmlFor="c-buffer" className="label">
            Intervalo entre consultas (min)
            <FieldHint label="Intervalo entre consultas">
              Folga automática reservada depois de cada consulta (preparo, limpeza, anotações). Ex.: 10 deixa 10 minutos livres entre um atendimento e o próximo.
            </FieldHint>
          </label>
          <input id="c-buffer" name="bufferMinutes" type="number" min={0} max={240} required defaultValue={bufferMinutes} className="input" />
        </div>
      </div>
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar regras</SubmitButton>
    </form>
  );
}

export function HolidayForm({ clinicId }: { clinicId: string }) {
  const [state, action] = useActionState<AvailState, FormData>(addHoliday, undefined);
  useResultToast(state, "Feriado adicionado.");

  // Campos controlados: o React 19 limpa o form ao concluir a action (mesmo em
  // erro), o que apagaria a data/nome quando pedimos "Adicionar mesmo assim".
  const [date, setDate] = useState("");
  const [name, setName] = useState("");
  const [force, setForce] = useState(false);
  useEffect(() => { if (state?.ok) { setDate(""); setName(""); setForce(false); } }, [state]);

  const needsForce = !!state?.error && /mesmo assim/i.test(state.error);

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="clinicId" value={clinicId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="h-date" className="label">Data</label>
          <input id="h-date" name="date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className="input" />
        </div>
        <div>
          <label htmlFor="h-name" className="label">Nome</label>
          <input id="h-name" name="name" type="text" required placeholder="Ex.: Feriado municipal" value={name} onChange={(e) => setName(e.target.value)} className="input" />
        </div>
      </div>
      {needsForce && (
        <label className="anim-field flex items-start gap-2 rounded-lg bg-warn-50 px-3 py-2 text-xs text-warn" data-holiday-force>
          <input type="checkbox" name="force" value="1" checked={force} onChange={(e) => setForce(e.target.checked)} className="mt-0.5" />
          <span>Há consultas marcadas nesse dia. Declarar o feriado não cancela essas consultas; revise a agenda e remarque com o paciente.</span>
        </label>
      )}
      <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Salvando...">Adicionar feriado</SubmitButton>
    </form>
  );
}

export function RoomForm({ clinicId }: { clinicId: string }) {
  const [state, action] = useActionState<AvailState, FormData>(addRoom, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  useResultToast(state, "Sala adicionada.");
  return (
    <form ref={ref} action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="clinicId" value={clinicId} />
      <div className="flex-1">
        <label htmlFor="room-name" className="label">Nova sala</label>
        <input id="room-name" name="name" type="text" required placeholder="Ex.: Consultório 1" className="input" />
      </div>
      <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Salvando...">Adicionar</SubmitButton>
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
        <SubmitButton aria-label="Remover janela" pendingLabel="" className="text-faint hover:text-danger">×</SubmitButton>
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
        className="rounded text-warn transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-danger"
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
        <SubmitButton className="rounded text-[11px] font-medium text-danger underline decoration-danger/40 decoration-1 underline-offset-2 transition-colors hover:decoration-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger" pendingLabel="Removendo...">Remover mesmo assim</SubmitButton>
      </form>
      <button type="button" onClick={() => setConfirming(false)} className="rounded text-[11px] text-faint underline decoration-line decoration-1 underline-offset-2 transition-colors hover:text-ink hover:decoration-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">Cancelar</button>
    </span>
  );
}
