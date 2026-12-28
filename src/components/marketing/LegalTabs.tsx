"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IconLock, IconShield } from "@/components/icons";

const TABS = [
  { href: "/privacidade", label: "Política de Privacidade", Icon: IconShield },
  { href: "/termos", label: "Termos de Uso", Icon: IconLock },
];

export default function LegalTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Documentos legais" className="flex flex-wrap gap-2">
      {TABS.map((t) => {
        const active = pathname === t.href;
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={`inline-flex items-center gap-2 rounded-xl border px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1 ${
              active
                ? "border-brand bg-brand text-white shadow-[var(--shadow-card)]"
                : "border-line bg-surface text-muted hover:border-brand-100 hover:text-brand"
            }`}
          >
            <t.Icon className="h-4 w-4" />
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
