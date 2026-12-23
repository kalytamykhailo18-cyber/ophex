"use client";

import { useEffect } from "react";
import { IconX, IconArrowLeft } from "@/components/icons";

// Limite de erro do app (spec §134): uma leitura de backend que falha não pode
// derrubar a página nem mostrar tela em branco. O menu lateral e o topo seguem
// visíveis (renderizados pelo layout); aqui só trocamos a área de conteúdo por
// uma mensagem clara com "Tentar novamente" (reset re-renderiza o segmento).
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Mantém o erro no console do navegador para diagnóstico; nenhum dado do
    // paciente é enviado para fora.
    console.error("Erro ao carregar a página:", error);
  }, [error]);

  return (
    <div className="mx-auto max-w-lg py-12">
      <div className="empty">
        <span className="mb-2 flex h-10 w-10 items-center justify-center rounded-full bg-danger-50 text-danger">
          <IconX className="h-5 w-5" />
        </span>
        <p className="text-sm font-medium text-ink">Não foi possível carregar esta página</p>
        <p className="mt-1 text-xs text-muted">
          A falha foi momentânea. Tente de novo; o restante do sistema continua funcionando pelo menu ao lado.
          {error.digest ? <span className="mt-1 block text-faint">Código: {error.digest}</span> : null}
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          <button onClick={() => reset()} className="btn btn-primary">Tentar novamente</button>
          <a href="/dashboard" className="btn btn-outline"><IconArrowLeft className="h-4 w-4" /> Voltar ao início</a>
        </div>
      </div>
    </div>
  );
}
