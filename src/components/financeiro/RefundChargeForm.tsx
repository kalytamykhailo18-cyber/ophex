"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { refundCharge } from "@/lib/actions/payments";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

// Estorno é alto risco (devolve dinheiro de verdade no provedor e, opcionalmente,
// cancela a consulta), então confirma antes de enviar (§137). Dinheiro = o
// desfecho REAL tem de aparecer: um estorno recusado pelo provedor, uma corrida
// perdida ou um valor inválido mostram o motivo e reabilitam o formulário (campos
// preservados); um estorno parcial bem-sucedido NÃO deixa a tela presa (o antigo
// <form action> não resetava o estado e, como "partially_refunded" ainda casa a
// branch, o diálogo ficava travado em "Estornando..."). §50/§52/§58.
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
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [summary, setSummary] = useState<{ amount: string; cancelAppt: boolean }>({ amount: "", cancelAppt: false });

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = formRef.current;
    if (!form) return;
    if (!form.reportValidity()) return; // motivo é obrigatório (validação nativa)
    const amount = (form.elements.namedItem("amount") as HTMLInputElement | null)?.value.trim() ?? "";
    const cancelAppt = (form.elements.namedItem("cancelAppointment") as HTMLInputElement | null)?.checked ?? false;
    setSummary({ amount, cancelAppt });
    setOpen(true);
  }

  function doRefund() {
    const form = formRef.current;
    if (!form) return;
    const fd = new FormData(form);
    start(async () => {
      const res = await refundCharge(fd);
      router.refresh();
      if (res && res.ok) {
        setOpen(false);
        const label = (res.refundCents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
        toast.success(res.full ? `Cobrança estornada (${label}). Valor devolvido ao paciente.` : `Estorno parcial de ${label} registrado.`);
        return;
      }
      // Recusa: mantém o diálogo fechado e o formulário com os dados preenchidos
      // para nova tentativa; mostra o motivo real, nunca um falso sucesso.
      setOpen(false);
      toast.error(res?.error ?? "Não foi possível estornar a cobrança.");
    });
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className="space-y-2">
      <input type="hidden" name="id" value={id} />
      <label htmlFor="refund-reason" className="label">Estornar cobrança</label>
      <input id="refund-reason" name="reason" type="text" required placeholder="Motivo (obrigatório)" className="input" disabled={pending} />
      <input name="amount" type="text" inputMode="decimal" placeholder="Valor (vazio = total restante)" className="input" disabled={pending} />
      {hasAppointment ? (
        <label className="flex items-center gap-2 text-sm text-muted">
          <input type="checkbox" name="cancelAppointment" value="1" className="h-4 w-4 rounded border-line-strong" disabled={pending} />
          Cancelar também a consulta vinculada
        </label>
      ) : null}
      <button type="submit" className="btn btn-sm btn-danger-ghost w-full" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined}>
        {pending ? "Estornando..." : "Estornar"}
      </button>

      <ConfirmDialog
        open={open}
        danger
        pending={pending}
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
        onConfirm={doRefund}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      />
    </form>
  );
}
