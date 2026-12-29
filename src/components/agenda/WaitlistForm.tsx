"use client";

import { useActionState, useEffect, useRef } from "react";
import { addToWaitlist } from "@/lib/actions/waitlist";
import { Spinner } from "@/components/ui/SubmitButton";

type Opt = { id: string; name: string };

// Formulário de inclusão na lista de espera (spec 7). Paciente é obrigatório;
// profissional e serviço são preferências; a preferência de período é texto livre.
export default function WaitlistForm({
  patients,
  doctors,
  services,
}: {
  patients: Opt[];
  doctors: Opt[];
  services: Opt[];
}) {
  const [state, action, pending] = useActionState(addToWaitlist, undefined);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);

  if (patients.length === 0) {
    return <p className="text-sm text-muted">Cadastre um paciente primeiro na aba Pacientes.</p>;
  }

  return (
    <form ref={formRef} action={action} className="space-y-3">
      <div>
        <label htmlFor="wl-patient" className="label">Paciente</label>
        <select id="wl-patient" name="patientId" required defaultValue="" className="select">
          <option value="" disabled>Selecione o paciente</option>
          {patients.map((p) => (<option key={p.id} value={p.id}>{p.name}</option>))}
        </select>
      </div>

      {doctors.length > 0 ? (
        <div>
          <label htmlFor="wl-prof" className="label">Profissional preferido</label>
          <select id="wl-prof" name="doctorId" defaultValue="" className="select">
            <option value="">Qualquer profissional</option>
            {doctors.map((d) => (<option key={d.id} value={d.id}>{d.name}</option>))}
          </select>
        </div>
      ) : null}

      {services.length > 0 ? (
        <div>
          <label htmlFor="wl-service" className="label">Serviço</label>
          <select id="wl-service" name="serviceId" defaultValue="" className="select">
            <option value="">Sem serviço definido</option>
            {services.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
          </select>
        </div>
      ) : null}

      <div>
        <label htmlFor="wl-pref" className="label">Preferência de horário</label>
        <input id="wl-pref" name="preference" type="text" placeholder="Ex.: manhãs, a partir de 10/03" className="input" />
      </div>

      <div>
        <label htmlFor="wl-note" className="label">Observação</label>
        <input id="wl-note" name="note" type="text" placeholder="Opcional" className="input" />
      </div>

      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      {state?.ok ? <p className="anim-field rounded-lg bg-success-50 px-3 py-2 text-sm text-success">Adicionado à lista de espera.</p> : null}

      <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-primary w-full">
        {pending && <Spinner className="mr-2" />}
        {pending ? "Salvando..." : "Adicionar à lista"}
      </button>
    </form>
  );
}
