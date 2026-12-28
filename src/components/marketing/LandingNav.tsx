"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { IconActivity, IconMenu, IconX } from "@/components/icons";

const LINKS = [
  { href: "#recursos", label: "Recursos" },
  { href: "#ia", label: "Inteligência" },
  { href: "#precos", label: "Preços" },
  { href: "#seguranca", label: "Segurança" },
  { href: "#faq", label: "FAQ" },
];

export default function LandingNav() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 16);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 transition-all duration-300 ${
        scrolled ? "border-b border-white/10 bg-brand-700/80 backdrop-blur-md" : "bg-transparent"
      }`}
    >
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 lg:px-8">
        <Link href="/" className="flex items-center gap-2.5 rounded-lg text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 backdrop-blur">
            <IconActivity className="h-5 w-5" />
          </span>
          <span className="font-display text-lg font-extrabold tracking-tight">Ophex</span>
        </Link>

        <nav aria-label="Seções da página" className="hidden items-center gap-7 md:flex">
          {LINKS.map((l) => (
            <a key={l.href} href={l.href} className="rounded px-1 py-0.5 text-sm font-medium text-white/75 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80">
              {l.label}
            </a>
          ))}
        </nav>

        <div className="hidden items-center gap-2 md:flex">
          <Link href="/login" className="rounded-xl px-4 py-2 text-sm font-semibold text-white/85 transition-colors hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80">
            Entrar
          </Link>
          <Link href="/login" className="mf-shine rounded-xl bg-white px-4 py-2 text-sm font-bold text-brand shadow-lg transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/90 focus-visible:ring-offset-2 focus-visible:ring-offset-brand">
            Começar agora
          </Link>
        </div>

        <button onClick={() => setOpen((v) => !v)} className="rounded-lg p-0.5 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80 md:hidden" aria-label="Menu" aria-expanded={open}>
          {open ? <IconX className="h-6 w-6" /> : <IconMenu className="h-6 w-6" />}
        </button>
      </div>

      {/* Mobile menu */}
      {open ? (
        <div className="anim-pop origin-top border-t border-white/10 bg-brand-700/95 px-5 py-4 backdrop-blur-md md:hidden">
          <nav aria-label="Seções da página (celular)" className="flex flex-col gap-1">
            {LINKS.map((l) => (
              <a key={l.href} href={l.href} onClick={() => setOpen(false)} className="rounded-lg px-3 py-2.5 text-sm font-medium text-white/80 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/80">
                {l.label}
              </a>
            ))}
            <Link href="/login" className="mt-2 rounded-xl bg-white px-4 py-2.5 text-center text-sm font-bold text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/90 focus-visible:ring-offset-2 focus-visible:ring-offset-brand-700">
              Começar agora
            </Link>
          </nav>
        </div>
      ) : null}
    </header>
  );
}
