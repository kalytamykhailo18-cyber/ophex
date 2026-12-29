"use client";

import { useActionState, useEffect, useState } from "react";
import { addRxItem, signPrescription, saveRxTemplate } from "@/lib/actions/prescriptions";
import { COMMON_MEDS } from "@/lib/meds";
import { IconPlus } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { Spinner } from "@/components/ui/SubmitButton";

// Adiciona um item estruturado à receita (spec 8.3).
export function RxItemForm({ rxId }: { rxId: string }) {
  const [state, action, pending] = useActionState(addRxItem, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  useEffect(() => {
    if (state?.ok) {
      panelRef.current?.reset();
    }
  }, [state, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-primary">
        <IconPlus className="h-4 w-4" /> Adicionar item
      </button>
    );
  }

  return (
    <form ref={panelRef} action={action} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <input type="hidden" name="id" value={rxId} />
      <datalist id="common-meds">
        {COMMON_MEDS.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <div>
        <label className="label">Medicamento</label>
        <input name="name" list="common-meds" required placeholder="Ex.: Amoxicilina" className="input" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div><label className="label">Dose</label><input name="dose" placeholder="500 mg" className="input" /></div>
        <div><label className="label">Via</label><input name="route" placeholder="Oral" className="input" /></div>
        <div><label className="label">Frequência</label><input name="frequency" placeholder="8/8h" className="input" /></div>
        <div><label className="label">Duração</label><input name="duration" placeholder="7 dias" className="input" /></div>
        <div><label className="label">Quantidade</label><input name="quantity" placeholder="1 caixa" className="input" /></div>
      </div>
      <div><label className="label">Orientações</label><input name="instructions" placeholder="Tomar após as refeições" className="input" /></div>
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Adicionando..." : "Adicionar"}</button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Fechar</button>
      </div>
    </form>
  );
}

// Painel de assinatura com alerta interruptivo de alergia/interação (spec 8.3).
export function RxSignPanel({ rxId }: { rxId: string }) {
  const [state, action, pending] = useActionState(signPrescription, undefined);
  const needAck = Boolean(state?.requireAck);

  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={rxId} />
      {needAck ? (
        <div className="anim-field space-y-2 rounded-xl border border-danger/30 bg-danger-50 p-3">
          <div className="text-sm font-bold text-danger">Conflito clínico detectado</div>
          <ul className="list-disc space-y-1 pl-5 text-sm text-danger">
            {state?.conflicts?.map((c, i) => <li key={i}>{c}</li>)}
          </ul>
          <div>
            <label className="label text-danger">Justificativa para prosseguir (obrigatória)</label>
            <textarea name="overrideReason" required rows={2} className="textarea" placeholder="Ex.: benefício supera o risco; paciente ciente." />
          </div>
          <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-danger-ghost">
            {pending && <Spinner className="mr-2" />}
            {pending ? "Enviando..." : "Assinar mesmo assim"}
          </button>
        </div>
      ) : (
        <>
          {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
          <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-primary">
            {pending && <Spinner className="mr-2" />}
            {pending ? "Enviando..." : "Enviar para assinatura"}
          </button>
        </>
      )}
    </form>
  );
}

// Salva os itens atuais como um modelo reutilizável.
export function SaveTemplateForm({ rxId }: { rxId: string }) {
  const [state, action, pending] = useActionState(saveRxTemplate, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  useEffect(() => {
    if (state?.ok) {
      panelRef.current?.reset();
      setOpen(false);
    }
  }, [state, panelRef]);

  if (!open) {
    return <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-outline">Salvar como modelo</button>;
  }
  return (
    <form ref={panelRef} action={action} className="anim-field flex items-end gap-2">
      <input type="hidden" name="id" value={rxId} />
      <div className="flex-1">
        <label className="label">Nome do modelo</label>
        <input name="name" required placeholder="Ex.: Antibiótico padrão" className="input" />
      </div>
      <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Salvando..." : "Salvar"}</button>
      <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      {state?.error ? <p className="w-full rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
    </form>
  );
}

// Impressão do documento (spec 8.3). A marca d'água de quem/quando sai no cabeçalho.
export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className="btn btn-sm btn-outline">
      Imprimir
    </button>
  );
}
