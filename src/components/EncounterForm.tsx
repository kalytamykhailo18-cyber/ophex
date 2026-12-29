"use client";

import { useActionState, useEffect, useState } from "react";
import { createEncounter } from "@/lib/actions/encounters";
import { IconPlus } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { Spinner } from "@/components/ui/SubmitButton";

export default function EncounterForm({ patientId }: { patientId: string }) {
  const [state, action, pending] = useActionState(createEncounter, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });

  useEffect(() => {
    if (state?.ok) {
      panelRef.current?.reset();
      setOpen(false);
    }
  }, [state, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-primary">
        <IconPlus className="h-4 w-4" /> Novo atendimento
      </button>
    );
  }

  return (
    <form ref={panelRef} action={action} className="anim-field card card-pad w-full space-y-3">
      <input type="hidden" name="patientId" value={patientId} />
      <h3 className="text-sm font-semibold text-ink">Registrar atendimento</h3>

      <div>
        <label className="label">Queixa principal</label>
        <input name="complaint" placeholder="Ex.: Dor lombar" className="input" />
      </div>
      <div>
        <label className="label">Evolução</label>
        <textarea name="notes" required rows={4} placeholder="Evolução, exame físico, conduta" className="textarea" />
      </div>
      <div>
        <label className="label">Diagnóstico / CID</label>
        <input name="diagnosis" placeholder="Opcional" className="input" />
      </div>

      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}

      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-primary">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Salvando..." : "Salvar atendimento"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
