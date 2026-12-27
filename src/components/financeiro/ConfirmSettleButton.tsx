"use client";

import { useRef, useState } from "react";
import { brl } from "@/lib/format";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

// Conciliar um lote é final: grava o pago por guia, fixa a glosa (faturado - pago)
// e trava o lote (não dá para editar nem cancelar depois). Então confirma antes
// (§137) e, principalmente, MOSTRA a glosa que será registrada — assim um valor
// digitado errado numa guia aparece como glosa inesperada antes de ser gravado.
// Lê os próprios inputs do formulário no clique e espelha o teto do servidor
// (pago por guia nunca passa do faturado da guia).
export default function ConfirmSettleButton() {
  const btnRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [sum, setSum] = useState<{ billed: number; paid: number; glosa: number }>({ billed: 0, paid: 0, glosa: 0 });

  function compute(form: HTMLFormElement) {
    let billed = 0;
    let paid = 0;
    form.querySelectorAll<HTMLInputElement>("input[data-batch-guide-paid]").forEach((el) => {
      const guideBilled = Math.max(0, Math.round(Number(el.dataset.billed) || 0));
      billed += guideBilled;
      const raw = el.value.trim();
      // vazio = pago integral (faturado); teto no faturado da guia, igual ao servidor
      const cents = raw === "" ? guideBilled : Math.min(guideBilled, Math.max(0, Math.round(Number(raw) * 100) || 0));
      paid += cents;
    });
    return { billed, paid, glosa: Math.max(0, billed - paid) };
  }

  function onClick() {
    const form = btnRef.current?.closest("form");
    if (!form) return;
    setSum(compute(form));
    setOpen(true);
  }

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        onClick={onClick}
        disabled={submitting}
        className="btn btn-sm btn-primary"
        data-batch-settle
      >
        {submitting ? "Conciliando..." : "Conciliar pagamento"}
      </button>

      <ConfirmDialog
        open={open}
        pending={submitting}
        title="Conciliar o pagamento do lote?"
        description={
          <>
            <span className="block">Faturado: <strong>{brl(sum.billed)}</strong></span>
            <span className="block">Pago informado: <strong>{brl(sum.paid)}</strong></span>
            <span className="block">Glosa registrada: <strong data-settle-glosa>{brl(sum.glosa)}</strong>{sum.glosa > 0 ? " (diferença não paga pela operadora)" : ""}</span>
            <span className="mt-2 block">A conciliação é final: depois de conciliado, o lote não pode ser editado nem cancelado.</span>
          </>
        }
        confirmLabel="Conciliar pagamento"
        cancelLabel="Revisar valores"
        onConfirm={() => {
          const form = btnRef.current?.closest("form");
          if (!form) return;
          setSubmitting(true);
          form.requestSubmit();
        }}
        onClose={() => {
          if (!submitting) setOpen(false);
        }}
      />
    </>
  );
}
