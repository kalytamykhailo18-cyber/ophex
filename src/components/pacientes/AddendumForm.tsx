"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { addAddendum } from "@/lib/actions/encounters";

// Adendo datado a um atendimento assinado (spec 8.2): o original é mantido,
// o adendo é apenas acrescentado.
export default function AddendumForm({ encounterId }: { encounterId: string }) {
  const [state, action, pending] = useActionState(addAddendum, undefined);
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
      <button onClick={() => setOpen(true)} className="btn btn-sm btn-outline">
        Adicionar adendo
      </button>
    );
  }

  return (
    <form ref={formRef} action={action} className="space-y-2">
      <input type="hidden" name="id" value={encounterId} />
      <label className="label">Adendo / correção</label>
      <textarea name="text" rows={3} required placeholder="Acréscimo ao atendimento assinado" className="textarea" />
      {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="btn btn-sm btn-primary">
          {pending ? "Salvando..." : "Salvar adendo"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
