"use client";

import { useActionState, useEffect, useState } from "react";
import {
  addProcedureMaterial,
  attachConsent,
  saveProcedureInstructions,
} from "@/lib/actions/procedures";
import { IconPlus } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { Spinner } from "@/components/ui/SubmitButton";

type StockOption = { id: string; name: string; unit: string | null; quantity: number };

// Materiais consumidos no procedimento (spec 8.5). Escolher do estoque dá baixa;
// falta de estoque avisa mas não impede o registro.
export function MaterialForm({ procedureId, stock }: { procedureId: string; stock: StockOption[] }) {
  const [state, action, pending] = useActionState(addProcedureMaterial, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  useEffect(() => {
    if (state?.ok) panelRef.current?.reset();
  }, [state, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-primary">
        <IconPlus className="h-4 w-4" /> Adicionar material
      </button>
    );
  }
  return (
    <form ref={panelRef} action={action} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <input type="hidden" name="id" value={procedureId} />
      <div>
        <label className="label">Material do estoque</label>
        <select name="stockItemId" className="select">
          <option value="">— Fora do estoque (nome livre) —</option>
          {stock.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} ({s.quantity} {s.unit ?? "unid."})
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <label className="label">Nome (se fora do estoque)</label>
          <input name="name" placeholder="Ex.: Anestésico local" className="input" />
        </div>
        <div className="w-24">
          <label className="label">Qtd.</label>
          <input name="quantity" type="number" min={1} defaultValue={1} className="input" />
        </div>
      </div>
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      {state?.warn ? <p className="rounded-lg bg-warn-50 px-3 py-2 text-sm text-warn">{state.warn}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Adicionando..." : "Adicionar"}</button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Fechar</button>
      </div>
    </form>
  );
}

// Anexa o termo de consentimento do procedimento (spec 8.5).
export function ConsentForm({ procedureId, note }: { procedureId: string; note: string }) {
  const [state, action, pending] = useActionState(attachConsent, undefined);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={procedureId} />
      <div>
        <label className="label">Observação do consentimento</label>
        <input name="consentNote" defaultValue={note} placeholder="Ex.: Termo assinado em consulta" className="input" />
        <p className="mt-0.5 text-[11px] text-faint">O upload do PDF do termo entra com o armazenamento de arquivos; aqui registramos o anexo e a observação.</p>
      </div>
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Anexando..." : "Anexar consentimento"}</button>
    </form>
  );
}

// Instruções pré/pós-procedimento (spec 8.5).
export function InstructionsForm({ procedureId, instructions }: { procedureId: string; instructions: string }) {
  const [state, action, pending] = useActionState(saveProcedureInstructions, undefined);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={procedureId} />
      <div>
        <label className="label">Instruções ao paciente</label>
        <textarea name="instructions" rows={3} defaultValue={instructions} placeholder="Cuidados, repouso, sinais de alerta e retorno" className="textarea" />
      </div>
      <div className="flex items-center gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-outline">{pending && <Spinner className="mr-2" />}{pending ? "Salvando..." : "Salvar instruções"}</button>
        {state?.ok ? <span className="anim-field text-xs text-success">Salvo</span> : null}
      </div>
    </form>
  );
}
