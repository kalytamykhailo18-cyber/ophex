"use client";

import { useActionState, useEffect, useState } from "react";
import { addExamItem, updateExamRequest, uploadExamResult } from "@/lib/actions/exams";
import { COMMON_EXAMS } from "@/lib/exams";
import { IconPlus } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { Spinner } from "@/components/ui/SubmitButton";

// Adiciona um exame ao pedido (spec 8.4).
export function ExamItemForm({ examId }: { examId: string }) {
  const [state, action, pending] = useActionState(addExamItem, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  useEffect(() => {
    if (state?.ok) panelRef.current?.reset();
  }, [state, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-primary">
        <IconPlus className="h-4 w-4" /> Adicionar exame
      </button>
    );
  }
  return (
    <form ref={panelRef} action={action} className="anim-field flex items-end gap-2">
      <input type="hidden" name="id" value={examId} />
      <datalist id="common-exams">
        {COMMON_EXAMS.map((e) => <option key={e} value={e} />)}
      </datalist>
      <div className="flex-1">
        <label className="label">Exame</label>
        <input name="name" list="common-exams" required placeholder="Ex.: Hemograma completo" className="input" />
      </div>
      <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Adicionando..." : "Adicionar"}</button>
      <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Fechar</button>
      {state?.error ? <p className="w-full rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
    </form>
  );
}

// Indicação clínica + prioridade do pedido.
export function ExamMetaForm({ examId, indication, priority }: { examId: string; indication: string; priority: string }) {
  const [state, action, pending] = useActionState(updateExamRequest, undefined);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={examId} />
      <div>
        <label className="label">Indicação clínica</label>
        <input name="indication" defaultValue={indication} placeholder="Motivo clínico do pedido" className="input" />
      </div>
      <div className="flex items-end gap-2">
        <div>
          <label className="label">Prioridade</label>
          <select name="priority" defaultValue={priority} className="select w-auto">
            <option value="routine">Rotina</option>
            <option value="priority">Prioritário</option>
            <option value="urgent">Urgente</option>
          </select>
        </div>
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-outline">{pending && <Spinner className="mr-2" />}{pending ? "Salvando..." : "Salvar"}</button>
        {state?.ok ? <span className="anim-field text-xs text-success">Salvo</span> : null}
      </div>
    </form>
  );
}

// Anexa um resultado com confirmação de identidade do paciente (spec 8.4).
export function ExamResultUpload({ examId }: { examId: string }) {
  const [state, action, pending] = useActionState(uploadExamResult, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  useEffect(() => {
    if (state?.ok) {
      panelRef.current?.reset();
      setOpen(false);
    }
  }, [state, panelRef]);

  if (!open) {
    return <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-primary">Anexar resultado</button>;
  }
  return (
    <form ref={panelRef} action={action} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <input type="hidden" name="id" value={examId} />
      <div>
        <label className="label">Arquivo do resultado</label>
        <input name="fileName" required placeholder="Ex.: hemograma-maria.pdf" className="input" />
        <p className="mt-0.5 text-[11px] text-faint">O armazenamento real do arquivo (PDF/imagem) entra na fase de exames; aqui registramos a referência.</p>
      </div>
      <div>
        <label className="label">Valores / observações</label>
        <textarea name="value" rows={2} placeholder="Valores estruturados ou laudo resumido" className="textarea" />
      </div>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" name="confirmIdentity" value="1" className="h-4 w-4 rounded border-line-strong" />
        Confirmo que o resultado é deste paciente
      </label>
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Anexando..." : "Anexar"}</button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
