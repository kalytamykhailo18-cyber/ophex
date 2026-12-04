"use client";

import { useActionState, useEffect, useRef } from "react";
import { createAppointment } from "@/lib/actions/appointments";
import { IconCalendar } from "@/components/icons";

type Opt = { id: string; name: string };

export default function AppointmentForm({ patients }: { patients: Opt[] }) {
  const [state, action, pending] = useActionState(createAppointment, undefined);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={action} className="card card-pad space-y-3">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconCalendar className="h-4 w-4" /></span>
        <h2 className="text-sm font-semibold text-ink">Novo agendamento</h2>
      </div>

      {patients.length === 0 ? (
        <p className="text-sm text-muted">Cadastre um paciente primeiro na aba Pacientes.</p>
      ) : (
        <>
          <div>
            <label className="label">Paciente</label>
            <select name="patientId" required defaultValue="" className="select">
              <option value="" disabled>Selecione o paciente</option>
              {patients.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="label">Data e hora</label>
            <input name="startsAt" type="datetime-local" required className="input" />
          </div>

          <div>
            <label className="label">Motivo</label>
            <input name="reason" type="text" placeholder="Opcional" className="input" />
          </div>

          {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
          {state?.ok ? <p className="rounded-lg bg-success-50 px-3 py-2 text-sm text-success">Agendado.</p> : null}

          <button type="submit" disabled={pending} className="btn btn-primary w-full">
            {pending ? "Salvando..." : "Agendar"}
          </button>
        </>
      )}
    </form>
  );
}
