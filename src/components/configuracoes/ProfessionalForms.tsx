"use client";

import { useActionState, useState } from "react";
import { updateProfessional, deactivateProfessional, type ProfState } from "@/lib/actions/professionals";
import { IconCheck } from "@/components/icons";

type Opt = { id: string; name: string };

const DEFAULT_COLOR = "#22385D";

export function ProfessionalForm({
  doctorId,
  specialty,
  registration,
  agendaColor,
  services,
  assigned,
}: {
  doctorId: string;
  specialty: string | null;
  registration: string | null;
  agendaColor: string | null;
  services: Opt[];
  assigned: string[];
}) {
  const [state, action, pending] = useActionState<ProfState, FormData>(updateProfessional, undefined);
  const assignedSet = new Set(assigned);

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="doctorId" value={doctorId} />
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label">Especialidade</label>
          <input name="specialty" type="text" defaultValue={specialty ?? ""} placeholder="Ex.: Ortopedia" className="input" />
        </div>
        <div>
          <label className="label">Registro / conselho</label>
          <input name="registration" type="text" defaultValue={registration ?? ""} placeholder="Ex.: CRM 12345" className="input" />
        </div>
        <div>
          <label className="label">Cor na agenda</label>
          <input name="agendaColor" type="color" defaultValue={agendaColor ?? DEFAULT_COLOR} className="h-10 w-full rounded-lg border border-line bg-surface" />
        </div>
      </div>

      <div>
        <label className="label">Serviços que realiza</label>
        {services.length === 0 ? (
          <p className="text-xs text-faint">Nenhum serviço cadastrado. Crie serviços em Serviços e procedimentos.</p>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {services.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" name="services" value={s.id} defaultChecked={assignedSet.has(s.id)} className="h-4 w-4 rounded border-line-strong" />
                {s.name}
              </label>
            ))}
          </div>
        )}
      </div>

      {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      {state?.ok ? <p className="flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success"><IconCheck className="h-4 w-4" /> Salvo.</p> : null}
      <button type="submit" disabled={pending} className="btn btn-sm btn-primary">{pending ? "Salvando..." : "Salvar perfil"}</button>
    </form>
  );
}

// Deactivation guard (spec 14.7): a professional with future appointments must
// have them reassigned or cancelled first; the choice is explicit.
export function ProfessionalDeactivate({ doctorId, futureCount, others }: { doctorId: string; futureCount: number; others: Opt[] }) {
  const [open, setOpen] = useState(false);

  if (futureCount === 0) {
    return (
      <form action={deactivateProfessional} className="inline">
        <input type="hidden" name="doctorId" value={doctorId} />
        <button type="submit" className="btn btn-sm btn-ghost">Desativar</button>
      </form>
    );
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="btn btn-sm btn-ghost text-warn" title={`${futureCount} consulta(s) futura(s)`}>Desativar…</button>
    );
  }

  return (
    <div className="w-full rounded-lg border border-warn-50 bg-warn-50 p-3 text-sm">
      <p className="mb-2 text-warn">Há {futureCount} consulta(s) futura(s). Escolha o que fazer antes de desativar.</p>
      {others.length > 0 ? (
        <form action={deactivateProfessional} className="mb-2 flex flex-wrap items-end gap-2">
          <input type="hidden" name="doctorId" value={doctorId} />
          <input type="hidden" name="mode" value="reassign" />
          <div>
            <label className="label">Reatribuir para</label>
            <select name="targetDoctorId" required defaultValue="" className="select">
              <option value="" disabled>Selecione o profissional</option>
              {others.map((o) => (<option key={o.id} value={o.id}>{o.name}</option>))}
            </select>
          </div>
          <button type="submit" className="btn btn-sm btn-outline">Reatribuir e desativar</button>
        </form>
      ) : (
        <p className="mb-2 text-xs text-faint">Não há outro profissional ativo para reatribuir.</p>
      )}
      <form action={deactivateProfessional} className="flex items-center gap-2">
        <input type="hidden" name="doctorId" value={doctorId} />
        <input type="hidden" name="mode" value="cancel" />
        <button type="submit" className="btn btn-sm btn-danger-ghost">Cancelar consultas e desativar</button>
        <button type="button" onClick={() => setOpen(false)} className="text-xs text-faint hover:text-ink">Voltar</button>
      </form>
    </div>
  );
}
