"use client";

// Feedback imediato ao clicar num item de navegação: enquanto a próxima página
// carrega, o item mostra um pequeno indicador de progresso. useLinkStatus (Next
// 16, next/link) só vale DENTRO de um <Link>, então este componente é renderizado
// como filho do link. Para não piscar numa navegação instantânea (rota já
// pré-carregada), ele começa invisível e só aparece se a transição passar de
// ~120ms (transição de opacidade com atraso).

import { useLinkStatus } from "next/link";

export default function NavPending({ className = "" }: { className?: string }) {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden
      className={`ml-auto inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center transition-opacity duration-150 ${
        pending ? "opacity-100 delay-150" : "opacity-0"
      } ${className}`}
    >
      <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" />
    </span>
  );
}
