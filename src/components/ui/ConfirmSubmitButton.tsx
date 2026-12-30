"use client";

import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

// Botão genérico para uma ação de servidor destrutiva/irreversível: confirma antes
// de disparar (§137), mostra carregando no botão de confirmar e dá um aviso de
// sucesso (§141). A action precisa ser "revalidate-only" (sem redirect), porque o
// botão a chama imperativamente e atualiza a página no lugar com router.refresh().
// Preserva os seletores existentes do botão via `triggerProps` (data-*/aria-*).
export default function ConfirmSubmitButton({
  action,
  fields,
  triggerLabel,
  triggerClassName = "btn btn-sm btn-danger-ghost",
  triggerProps,
  triggerTitle,
  disabled = false,
  title,
  description,
  confirmLabel = "Confirmar",
  cancelLabel = "Voltar",
  successMessage,
  danger = true,
}: {
  // Em geral a action é revalidate-only (Promise<void>) e o sucesso é o próprio
  // fim. Mas quando ela pode recusar silenciosamente (corrida perdida, estado já
  // mudado), devolve um resultado discriminado e a UI mostra o desfecho REAL em
  // vez do aviso fixo de sucesso (§52). Ex.: expirar uma reserva já paga.
  action: (formData: FormData) => Promise<void | { ok: boolean; error?: string }>;
  fields: Record<string, string>;
  triggerLabel: ReactNode;
  triggerClassName?: string;
  triggerProps?: Record<string, string>;
  triggerTitle?: string;
  disabled?: boolean;
  title: string;
  description: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  successMessage: string;
  danger?: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  function confirm() {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    start(async () => {
      const res = await action(fd);
      router.refresh();
      // Sem falso sucesso: numa recusa (ok: false) mostra o motivo real e mantém
      // o diálogo aberto para nova tentativa; o aviso fixo só vale no sucesso.
      if (res && res.ok === false) {
        toast.error(res.error ?? "Não foi possível concluir a ação.");
        return;
      }
      setOpen(false);
      toast.success(successMessage);
    });
  }

  return (
    <>
      <button
        type="button"
        className={triggerClassName}
        onClick={() => setOpen(true)}
        disabled={disabled}
        title={triggerTitle}
        aria-haspopup="dialog"
        {...triggerProps}
      >
        {triggerLabel}
      </button>
      <ConfirmDialog
        open={open}
        danger={danger}
        pending={pending}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        onConfirm={confirm}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      />
    </>
  );
}
