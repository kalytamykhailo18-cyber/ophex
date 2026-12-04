"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createEncounter } from "@/lib/actions/encounters";

export default function EncounterForm({ patientId }: { patientId: string }) {
  const [state, action, pending] = useActionState(createEncounter, undefined);
  const [open, setOpen] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) {
      formRef.current?.reset();
      setOpen(false);
    }
  }, [state]);

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
      >
        Novo atendimento
      </button>
    );
  }

  return (
    <form
      ref={formRef}
      action={action}
      className="w-full space-y-3 rounded-xl border border-slate-200 bg-white p-5"
    >
      <input type="hidden" name="patientId" value={patientId} />
      <h3 className="text-sm font-semibold text-slate-800">Registrar atendimento</h3>

      <input
        name="complaint"
        placeholder="Queixa principal"
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
      />
      <textarea
        name="notes"
        required
        rows={4}
        placeholder="Evolução, exame físico, conduta"
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
      />
      <input
        name="diagnosis"
        placeholder="Diagnóstico / CID (opcional)"
        className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
      />

      {state?.error ? <p className="text-sm text-red-600">{state.error}</p> : null}

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
        >
          {pending ? "Salvando..." : "Salvar atendimento"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100"
        >
          Cancelar
        </button>
      </div>
    </form>
  );
}
