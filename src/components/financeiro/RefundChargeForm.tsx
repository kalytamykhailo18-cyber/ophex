"use client";

import { useRef, useState } from "react";
import { refundCharge } from "@/lib/actions/payments";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

// Estorno é alto risco (devolve dinheiro de verdade no provedor e, opcionalmente,
// cancela a consulta), então confirma antes de enviar (§137) — como o cancelamento
// já fazia. Mantém os campos do formulário (motivo obrigatório, valor parcial
// opcional, cancelar-consulta) e só intercepta o envio para confirmar.
export default function RefundChargeForm({
  id,
  hasAppointment,
  remainingLabel,
}: {
  id: string;
  hasAppointment: boolean;
  remainingLabel: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [summary, setSummary] = useState<{ amount: string; cancelAppt: boolean }>({ amount: "", cancelAppt: false });

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (confirmed.current) {
      confirmed.current = false; // já confirmado: deixa enviar de verdade
      return;
    }
    const form = formRef.current;
    if (!form) return;
    if (!form.reportValidity()) return; // motivo é obrigatório (validação nativa)
    e.preventDefault();
    const amount = (form.elements.namedItem("amount") as HTMLInputElement | null)?.value.trim() ?? "";
    const cancelAppt = (form.elements.namedItem("cancelAppointment") as HTMLInputElement | null)?.checked ?? false;
    setSummary({ amount, cancelAppt });
    setOpen(true);
  }

  return (
    <form ref={formRef} action={refundCharge} onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <label htmlFor="refund-reason" className="label">Estornar cobrança</label>
      <input id="refund-reason" name="reason" type="text" required placeholder="Motivo (obrigatório)" className="input" />
      <input name="amount" type="text" inputMode="decimal" placeholder="Valor (vazio = total restante)" className="input" />
      {hasAppointment ? (
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" name="cancelAppointment" value="1" className="h-4 w-4 rounded border-line-strong" />
          Cancelar também a consulta vinculada
        </label>
      ) : null}
      <SubmitButton className="btn btn-sm btn-danger-ghost w-full" pendingLabel="Estornando...">Estornar</SubmitButton>

      <ConfirmDialog
        open={open}
        danger
        pending={submitting}
        title="Estornar esta cobrança?"
        description={
          <>
            {summary.amount
              ? <>Será estornado <strong>R$ {summary.amount}</strong> ao paciente. </>
              : <>Será estornado o <strong>total restante ({remainingLabel})</strong> ao paciente. </>}
            O estorno é processado no provedor e não pode ser desfeito.
            {summary.cancelAppt ? <> A consulta vinculada também será <strong>cancelada</strong>.</> : null}
          </>
        }
        confirmLabel="Estornar"
        cancelLabel="Cancelar"
        onConfirm={() => {
          confirmed.current = true;
          setSubmitting(true);
          formRef.current?.requestSubmit();
        }}
        onClose={() => {
          if (!submitting) setOpen(false);
        }}
      />
    </form>
  );
}
