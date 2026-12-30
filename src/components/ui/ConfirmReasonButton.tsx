"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

// Como ConfirmSubmitButton, mas a ação destrutiva exige um motivo obrigatório
// (ex.: cancelar uma cobrança/conta). O motivo é pedido dentro do próprio diálogo
// de confirmação, com validação inline; só então dispara a server action
// (revalidate-only) e dá o aviso de sucesso (§137/§141).
export default function ConfirmReasonButton({
  action,
  fields,
  triggerLabel,
  triggerClassName = "btn btn-sm btn-danger-ghost",
  triggerProps,
  title,
  description,
  reasonLabel = "Motivo (obrigatório)",
  reasonPlaceholder = "Motivo",
  confirmLabel = "Confirmar",
  cancelLabel = "Voltar",
  successMessage,
  reasonFieldName = "reason",
}: {
  // A ação pode ser revalidate-only (Promise<void>, o sucesso é o próprio fim) ou
  // devolver um resultado discriminado — ex.: cancelar uma cobrança, que pode ser
  // recusada pelo provedor ou perder uma corrida. Quando devolve { ok: false }, a
  // UI mostra o erro REAL em vez do falso "sucesso" (§52, sem falso sucesso).
  action: (formData: FormData) => Promise<void | { ok: boolean; error?: string }>;
  fields: Record<string, string>;
  triggerLabel: ReactNode;
  triggerClassName?: string;
  triggerProps?: Record<string, string>;
  title: string;
  description?: ReactNode;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  successMessage: string;
  reasonFieldName?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState(false);

  function close() {
    if (pending) return;
    setOpen(false);
    setErr(false);
  }

  function confirm() {
    if (!reason.trim()) {
      setErr(true);
      return;
    }
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    fd.set(reasonFieldName, reason.trim());
    start(async () => {
      const res = await action(fd);
      router.refresh();
      // Falso sucesso é proibido: se a ação recusou (ok: false), mostra o motivo
      // real e mantém o diálogo aberto com o motivo digitado preservado para retry.
      if (res && res.ok === false) {
        toast.error(res.error ?? "Não foi possível concluir a ação.");
        return;
      }
      setOpen(false);
      setReason("");
      setErr(false);
      toast.success(successMessage);
    });
  }

  return (
    <>
      <button type="button" className={triggerClassName} onClick={() => setOpen(true)} aria-haspopup="dialog" {...triggerProps}>
        {triggerLabel}
      </button>
      <ConfirmDialog
        open={open}
        danger
        pending={pending}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        onConfirm={confirm}
        onClose={close}
      >
        <label className="label" htmlFor="confirm-reason">{reasonLabel}</label>
        <input
          id="confirm-reason"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            if (e.target.value.trim()) setErr(false);
          }}
          placeholder={reasonPlaceholder}
          className={`input ${err ? "border-danger" : ""}`}
          aria-invalid={err || undefined}
          autoFocus
        />
        {err ? <p className="anim-field mt-0.5 text-[11px] text-danger">Informe o motivo para continuar.</p> : null}
      </ConfirmDialog>
    </>
  );
}
