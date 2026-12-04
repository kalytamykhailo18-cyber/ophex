"use client";

import { useActionState, useEffect, useRef } from "react";
import { createAppointment } from "@/lib/actions/appointments";

type Opt = { id: string; name: string };

export default function AppointmentForm({ patients }: { patients: Opt[] }) {
  const [state, action, pending] = useActionState(createAppointment, undefined);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  return (
    <form
      ref={formRef}
      action={action}
      className="space-y-3 rounded-xl border border-slate-200 bg-white p-5"
    >
      <h2 className="text-sm font-semibold text-slate-800">Novo agendamento</h2>

      {patients.length === 0 ? (
        <p className="text-sm text-slate-500">
          Cadastre um paciente primeiro na aba Pacientes.
        </p>
      ) : (
        <>
          <select
            name="patientId"
            required
            defaultValue=""
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="" disabled>
              Selecione o paciente
            </option>
            {patients.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <input
            name="startsAt"
            type="datetime-local"
            required
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />

          <input
            name="reason"
            type="text"
            placeholder="Motivo (opcional)"
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />

          {state?.error ? <p className="text-sm text-red-600">{state.error}</p> : null}
          {state?.ok ? <p className="text-sm text-green-600">Agendado.</p> : null}

          <button
            type="submit"
            disabled={pending}
            className="w-full rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
          >
            {pending ? "Salvando..." : "Agendar"}
          </button>
        </>
      )}
    </form>
  );
}
