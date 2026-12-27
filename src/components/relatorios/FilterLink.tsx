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
  // Default to the shared .chip affordance (bordered pill at rest, filled navy
  // when selected via aria-current). A caller may still pass className to tweak
  // sizing, but the selected state is driven by aria-current, not color classes.
  const cls = className ?? "chip";
  return (
    <Link href={href} aria-current={active ? "page" : undefined} className={cls} {...rest}>
      {children}
      <LinkPending />
    </Link>
  );
}
