"use client";

import { useLinkStatus } from "next/link";
import { Spinner } from "@/components/ui/SubmitButton";

// Spinner que aparece enquanto a navegação do <Link> ancestral está pendente
// (§141), para abas/links de navegação não parecerem travados num clique.
// `useLinkStatus` só funciona dentro de um descendente do <Link>, então este
// componente precisa ser renderizado como filho do próprio <Link>.
// Overlay, não inline: o spinner é posicionado absoluto sobre o próprio controle
// (centralizado) em vez de ser anexado ao lado do rótulo. Assim o botão/aba/chip
// não muda de largura quando o spinner aparece/some — zero deslocamento de layout.
// As regras .mf-pending em globals.css deixam o controle `relative` e escondem o
// rótulo (text-transparent) enquanto está pendente.
export default function LinkPending({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  return pending ? (
    <span className="mf-pending" aria-hidden>
      <Spinner className={className ?? "h-3.5 w-3.5"} />
    </span>
  ) : null;
}
