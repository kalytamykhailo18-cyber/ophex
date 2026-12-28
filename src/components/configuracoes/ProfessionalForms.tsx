"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { updateProfessional, deactivateProfessional, type ProfState } from "@/lib/actions/professionals";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";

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
  const [state, action] = useActionState<ProfState, FormData>(updateProfessional, undefined);
  const assignedSet = new Set(assigned);
  const toast = useToast();
  const lastShown = useRef<ProfState>(undefined);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) { toast.success("Perfil do profissional salvo."); setDirty(false); }
    else if (state.error) toast.error(state.error);
  }, [state, toast]);

  return (
    <form action={action} onChange={() => { if (!dirty) setDirty(true); }} className="space-y-3">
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

      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar perfil</SubmitButton>
    </form>
  );
}

// Deactivation guard (spec 14.7): a professional with future appointments must
// have them reassigned or cancelled first; the choice is explicit.
export function ProfessionalDeactivate({ doctorId, futureCount, others }: { doctorId: string; futureCount: number; others: Opt[] }) {
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus<HTMLDivElement>(open, undefined, { focusPanel: true });

  if (futureCount === 0) {
    return (
      <form action={deactivateProfessional} className="inline">
        <input type="hidden" name="doctorId" value={doctorId} />
        <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Desativando...">Desativar</SubmitButton>
      </form>
    );
  }

  if (!open) {
    return (
      <button ref={triggerRef} type="button" onClick={() => setOpen(true)} className="btn btn-sm btn-ghost text-warn" title={`${futureCount} consulta(s) futura(s)`}>Desativar…</button>
    );
  }

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="group"
      aria-label="Desativar profissional: há consultas futuras"
      className="w-full rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm outline-none"
    >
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
          <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Reatribuindo...">Reatribuir e desativar</SubmitButton>
        </form>
      ) : (
        <p className="mb-2 text-xs text-faint">Não há outro profissional ativo para reatribuir.</p>
      )}
      <form action={deactivateProfessional} className="flex items-center gap-2">
        <input type="hidden" name="doctorId" value={doctorId} />
        <input type="hidden" name="mode" value="cancel" />
        <SubmitButton className="btn btn-sm btn-danger-ghost" pendingLabel="Desativando...">Cancelar consultas e desativar</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="rounded text-xs text-faint underline decoration-line decoration-1 underline-offset-2 transition-colors hover:text-ink hover:decoration-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">Voltar</button>
      </form>
    </div>
  );
}
