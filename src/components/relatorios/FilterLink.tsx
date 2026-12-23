"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import LinkPending from "@/components/ui/LinkPending";

// Aba de filtro de relatório (período/clínica/profissional). Encapsula o estilo
// padrão das abas e o estado de carregando. Passe `className` para sobrepor.
export default function FilterLink({
  href,
  active,
  className,
  children,
  ...rest
}: {
  href: string;
  active?: boolean;
  className?: string;
  children: ReactNode;
} & Record<`data-${string}`, string | undefined>) {
  const cls =
    className ?? `rounded px-2 py-0.5 ${active ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`;
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={cls} {...rest}>
      {children}
      <LinkPending />
    </Link>
  );
}
