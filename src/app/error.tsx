"use client";

import { useEffect } from "react";
import { IconArrowLeft } from "@/components/icons";

// Limite de erro de raiz (spec §134/§140): cobre as rotas FORA do grupo (app) —
// agendamento público, autoatendimento do paciente, cadastro, login, onboarding,
// operador. Sem ele, uma falha numa dessas páginas caía no global-error cru (ou na
// tela genérica do Next), o que é especialmente ruim nas páginas públicas vistas por
// pacientes. Renderiza dentro do layout raiz (o <html>/<body> seguem de pé), então é
// uma tela centralizada e autossuficiente, sem menu lateral — como o 404 de raiz.
// O limite do app ((app)/error.tsx) continua sendo o mais próximo para as rotas
// internas, então esta tela não as substitui.
export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Mantém o erro no console para diagnóstico; nenhum dado é enviado para fora.
    console.error("Erro na página:", error);
  }, [error]);

  return (
    <main className="flex min-h-full items-center justify-center bg-canvas px-4 py-16">
      <div className="w-full max-w-md text-center">
        <h1 className="text-lg font-semibold text-ink">Algo deu errado</h1>
        <p className="mt-1 text-sm text-muted">
          A página encontrou uma falha momentânea. Tente de novo; nenhum dado foi perdido.
          {error.digest ? <span className="mt-1 block text-faint">Código: {error.digest}</span> : null}
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <button onClick={() => reset()} className="btn btn-primary">Tentar novamente</button>
          <a href="/" className="btn btn-outline"><IconArrowLeft className="h-4 w-4" /> Ir para o início</a>
        </div>
      </div>
    </main>
  );
}
