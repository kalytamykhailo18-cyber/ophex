"use client";

import { useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/SubmitButton";

// Formulário do construtor de relatórios. Em vez de recarregar a página inteira a
// cada "Atualizar prévia", faz uma navegação suave (router.push dentro de uma
// transição), preservando a rolagem e mostrando carregando no botão enquanto a
// prévia é recalculada. Mantém method=get + action como fallback sem JS, e o
// estado do relatório continua todo na URL (continua compartilhável e com voltar).
export default function ReportPreviewForm({
  action,
  className,
  children,
}: {
  action: string;
  className?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  // Navega (soft) com o estado atual do formulário. Usado pelo submit explícito e
  // pelo onChange: como só há selects aqui (nenhum texto a perder), toda mudança
  // de opção já atualiza a URL/prévia. Sem isto, mexer num select e clicar em
  // "Salvar" (form separado, lê a config da URL) gravava a config ANTIGA, diferente
  // da opção visível no dropdown — gravação silenciosamente errada.
  const navigate = (formEl: HTMLFormElement) => {
    const params = new URLSearchParams();
    for (const [k, v] of new FormData(formEl).entries()) {
      const s = typeof v === "string" ? v : "";
      if (s) params.set(k, s);
    }
    const qs = params.toString();
    start(() => router.push(qs ? `${action}?${qs}` : action));
  };
  return (
    <form
      method="get"
      action={action}
      className={className}
      onSubmit={(e) => { e.preventDefault(); navigate(e.currentTarget); }}
      onChange={(e) => navigate(e.currentTarget)}
    >
      {children}
      <button
        type="submit"
        className="btn btn-sm btn-primary w-full"
        disabled={pending}
        aria-busy={pending || undefined}
        data-pending={pending ? "" : undefined}
        data-preview-submit
      >
        {pending ? <Spinner className="mr-2" /> : null}
        {pending ? "Atualizando prévia..." : "Atualizar prévia"}
      </button>
    </form>
  );
}
