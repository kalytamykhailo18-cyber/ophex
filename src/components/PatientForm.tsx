"use client";

import { useActionState, useEffect, useRef } from "react";
import { createPatient } from "@/lib/actions/patients";

type Clinic = { id: string; name: string };

export default function PatientForm({
  clinics,
  fixedClinic,
}: {
  clinics: Clinic[];
  fixedClinic: boolean;
}) {
  const [state, action, pending] = useActionState(createPatient, undefined);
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
      <h2 className="text-sm font-semibold text-slate-800">Novo paciente</h2>

      <input
        name="name"
        type="text"
        required
        placeholder="Nome completo"
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
      />

      <input
        name="phone"
        type="tel"
        placeholder="WhatsApp (ex.: 5562999990001)"
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
      />

      {!fixedClinic && clinics.length > 0 ? (
        <select
          name="clinicId"
          required
          defaultValue=""
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
        >
          <option value="" disabled>
            Clínica
          </option>
          {clinics.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      ) : null}

      <textarea
        name="notes"
        placeholder="Observações (opcional)"
        rows={2}
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
      />

      {state?.error ? <p className="text-sm text-red-600">{state.error}</p> : null}
      {state?.ok ? <p className="text-sm text-green-600">Paciente cadastrado.</p> : null}

      <button
        type="submit"
        disabled={pending}
        className="w-full rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
      >
        {pending ? "Salvando..." : "Cadastrar"}
      </button>
    </form>
  );
}
