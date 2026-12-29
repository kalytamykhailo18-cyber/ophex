"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Spinner } from "@/components/ui/SubmitButton";

// Botão de envio para formulários de FILTRO/BUSCA em GET (navegação nativa). Esses
// forms não passam por uma server action, então useFormStatus (do SubmitButton) nunca
// reporta "pending". Aqui ouvimos o submit do <form> pai e mostramos o indicador até
// a navegação trocar a página, dando o mesmo retorno visual dos demais botões do app.
// Reseta no bfcache (voltar), para o botão não ficar girando ao retornar.
export function FilterSubmit({
  children,
  className = "btn btn-sm btn-outline",
  pendingLabel,
  ...rest
}: {
  children: ReactNode;
  className?: string;
  pendingLabel?: string;
} & Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className" | "type">) {
  const ref = useRef<HTMLButtonElement>(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const onSubmit = () => setPending(true);
    const onPageShow = () => setPending(false);
    form.addEventListener("submit", onSubmit);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      form.removeEventListener("submit", onSubmit);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  return (
    <button
      ref={ref}
      type="submit"
      className={className}
      aria-busy={pending || undefined}
      data-pending={pending ? "" : undefined}
      {...rest}
    >
      {pending && <Spinner className="mr-2" />}
      {pending ? pendingLabel ?? children : children}
    </button>
  );
}
