"use client";

import { useActionState, useEffect, useRef } from "react";
import { idleResult, type FormResult } from "@/lib/form-result";
import { useToast } from "@/components/ui/Toast";

// Formulário padrão para server actions que devolvem FormResult. Liga a action
// ao useActionState e dispara um aviso (toast) quando o envio termina: sucesso
// (se successToast) ou erro. Use com <SubmitButton> dentro, para o retorno de
// "enviando" (desabilita + spinner). Mantém o form HTML, então funciona em
// Server Components passando a action por prop.
export default function ToastForm({
  action,
  children,
  className,
  successToast = true,
  onResult,
  ...rest
}: {
  action: (prev: FormResult, formData: FormData) => Promise<FormResult>;
  children: React.ReactNode;
  className?: string;
  successToast?: boolean;
  onResult?: (state: FormResult) => void;
} & Omit<React.FormHTMLAttributes<HTMLFormElement>, "action" | "children" | "className">) {
  const toast = useToast();
  const [state, formAction] = useActionState(action, idleResult);
  const last = useRef<FormResult>(idleResult);

  useEffect(() => {
    if (state === last.current || state.idle) return;
    last.current = state;
    if (state.ok) {
      if (successToast && state.message) toast.success(state.message);
    } else if (state.message) {
      toast.error(state.message);
    }
    onResult?.(state);
  }, [state, toast, successToast, onResult]);

  return (
    <form action={formAction} className={className} {...rest}>
      {children}
    </form>
  );
}
