"use client";

import { useFormStatus } from "react-dom";

// Botão de envio padrão para formulários com server actions. Durante o envio
// ele se desabilita (evita envio duplicado), mostra um indicador girando e
// troca o rótulo por um texto de progresso. Lê o estado do <form> pai por meio
// de useFormStatus, então precisa ficar dentro de um <form action={...}>.

export function Spinner({ className = "" }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={[
        "inline-block h-3.5 w-3.5 shrink-0 rounded-full border-2 border-current border-r-transparent align-[-2px]",
        "animate-[mf-spin_.6s_linear_infinite]",
        className,
      ].join(" ")}
    />
  );
}

export function SubmitButton({
  children,
  pendingLabel,
  className = "btn btn-primary",
  disabled = false,
  ...rest
}: {
  children: React.ReactNode;
  pendingLabel?: string;
  className?: string;
  disabled?: boolean;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className" | "disabled">) {
  const { pending } = useFormStatus();
  const busy = pending || disabled;
  return (
    <button
      type="submit"
      className={className}
      disabled={busy}
      aria-busy={pending || undefined}
      data-pending={pending ? "" : undefined}
      {...rest}
    >
      {pending && <Spinner className="mr-2" />}
      {pending ? pendingLabel ?? children : children}
    </button>
  );
}
