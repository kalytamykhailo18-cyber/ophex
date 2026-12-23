"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

type Item = { href: string; label: string };

// Backoffice top nav. Marks the current page with aria-current and matches the
// most specific route (so /operador does not stay active on /operador/suporte).
export default function OperatorNav({ items }: { items: Item[] }) {
  const pathname = usePathname();
  let activeHref = "";
  let bestLen = -1;
  for (const { href } of items) {
    if ((pathname === href || pathname.startsWith(href + "/")) && href.length > bestLen) {
      activeHref = href;
      bestLen = href.length;
    }
  }
  return (
    <nav aria-label="Navegação da operação" className="flex items-center gap-4 text-sm">
      {items.map(({ href, label }) => {
        const active = bestLen >= 0 && href === activeHref;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`font-medium transition-colors ${active ? "text-brand" : "text-muted hover:text-brand"}`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
