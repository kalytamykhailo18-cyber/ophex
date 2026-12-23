"use client";

import { useLinkStatus } from "next/link";
import { Spinner } from "@/components/ui/SubmitButton";

// Spinner que aparece enquanto a navegação do <Link> ancestral está pendente
// (§141), para abas/links de navegação não parecerem travados num clique.
// `useLinkStatus` só funciona dentro de um descendente do <Link>, então este
// componente precisa ser renderizado como filho do próprio <Link>.
export default function LinkPending({ className }: { className?: string }) {
  const { pending } = useLinkStatus();
  return pending ? (
    <Spinner className={className ?? "ml-1 inline-block h-3.5 w-3.5 align-[-2px]"} />
  ) : null;
}
