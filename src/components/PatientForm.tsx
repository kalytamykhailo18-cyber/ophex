"use client";

import { useActionState, useEffect, useRef } from "react";
import { createPatient } from "@/lib/actions/patients";
import { IconUsers } from "@/components/icons";

type Clinic = { id: string; name: string };

export default function PatientForm({ clinics, fixedClinic }: { clinics: Clinic[]; fixedClinic: boolean }) {
  const [state, action, pending] = useActionState(createPatient, undefined);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  return (
    <form ref={formRef} action={action} className="card card-pad space-y-3">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconUsers className="h-4 w-4" /></span>
        <h2 className="text-sm font-semibold text-ink">Novo paciente</h2>
      </div>

      <div>
        <label className="label">Nome completo</label>
        <input name="name" type="text" required placeholder="Ex.: Maria Silva" className="input" />
      </div>

      <div>
        <label className="label">WhatsApp</label>
        <input name="phone" type="tel" placeholder="Ex.: 5562999990001" className="input" />
      </div>

      {!fixedClinic && clinics.length > 0 ? (
        <div>
          <label className="label">Clínica</label>
          <select name="clinicId" required defaultValue="" className="select">
            <option value="" disabled>Selecione a clínica</option>
            {clinics.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>
      ) : null}

      <div>
        <label className="label">Observações</label>
        <textarea name="notes" placeholder="Opcional" rows={2} className="textarea" />
      </div>

      {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      {state?.ok ? <p className="rounded-lg bg-success-50 px-3 py-2 text-sm text-success">Paciente cadastrado.</p> : null}

      <button type="submit" disabled={pending} className="btn btn-primary w-full">
        {pending ? "Salvando..." : "Cadastrar"}
      </button>
    </form>
  );
}
