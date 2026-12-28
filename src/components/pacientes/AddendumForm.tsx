"use client";

import { useActionState, useEffect, useState } from "react";
import { addAddendum } from "@/lib/actions/encounters";
import { useRevealFocus } from "@/components/ui/useRevealFocus";

// Adendo datado a um atendimento assinado (spec 8.2): o original é mantido,
// o adendo é apenas acrescentado.
export default function AddendumForm({ encounterId }: { encounterId: string }) {
  const [state, action, pending] = useActionState(addAddendum, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open);

  useEffect(() => {
    if (state?.ok) {
      panelRef.current?.reset();
      setOpen(false);
    }
  }, [state, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-outline">
        Adicionar adendo
      </button>
    );
  }

  return (
    <form ref={panelRef} action={action} className="space-y-2">
      <input type="hidden" name="id" value={encounterId} />
      <label className="label">Adendo / correção</label>
      <textarea name="text" rows={3} required placeholder="Acréscimo ao atendimento assinado" className="textarea" />
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="btn btn-sm btn-primary">
          {pending ? "Salvando..." : "Salvar adendo"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
