"use client";

import { useRef, useState, type ReactNode } from "react";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

// Para uma ação destrutiva que NAVEGA ao concluir (a server action redireciona,
// ex.: excluir um agente/fluxo/coleção e voltar para a lista). Diferente de
// ConfirmSubmitButton (que fica na página e dá toast), aqui o envio é nativo via
// requestSubmit, preservando o redirect da action; o feedback é a própria
// navegação. Confirma antes de enviar (§137) e mostra carregando no confirmar.
export default function ConfirmFormButton({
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
  danger = true,
}: {
  action: (formData: FormData) => void | Promise<void>;
  fields: Record<string, string>;
  triggerLabel: ReactNode;
  triggerClassName?: string;
  triggerProps?: Record<string, string>;
  triggerTitle?: string;
  disabled?: boolean;
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  return (
    <>
      <form ref={formRef} action={action} className="contents">
        {Object.entries(fields).map(([k, v]) => (
          <input key={k} type="hidden" name={k} value={v} />
        ))}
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
      </form>
      <ConfirmDialog
        open={open}
        danger={danger}
        pending={submitting}
        title={title}
        description={description}
        confirmLabel={confirmLabel}
        cancelLabel={cancelLabel}
        onConfirm={() => {
          setSubmitting(true);
          formRef.current?.requestSubmit();
        }}
        onClose={() => {
          if (!submitting) setOpen(false);
        }}
      />
    </>
  );
}
