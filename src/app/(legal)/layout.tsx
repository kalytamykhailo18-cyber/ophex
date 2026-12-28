import Link from "next/link";
import LegalTabs from "@/components/marketing/LegalTabs";
import { IconActivity, IconArrowLeft, IconHeart } from "@/components/icons";

export default function LegalLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-full flex-col bg-surface text-ink">
      {/* Cabeçalho */}
      <header className="sticky top-0 z-40 border-b border-line bg-surface/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5 lg:px-8">
          <Link href="/" className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand text-white">
              <IconActivity className="h-5 w-5" />
            </span>
            <span className="font-display text-lg font-extrabold tracking-tight text-ink">Ophex</span>
          </Link>
          <div className="flex items-center gap-2">
            <Link
              href="/"
              className="hidden items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold text-muted transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface sm:inline-flex"
            >
              <IconArrowLeft className="h-4 w-4" /> Voltar ao site
            </Link>
            <Link
              href="/login"
              className="hidden items-center rounded-xl px-4 py-2 text-sm font-semibold text-muted transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface sm:inline-flex"
            >
              Entrar
            </Link>
            <Link
              href="/cadastro"
              className="rounded-xl bg-brand px-4 py-2 text-sm font-bold text-white shadow-[var(--shadow-card)] transition-transform hover:scale-[1.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              Criar conta
            </Link>
          </div>
        </div>
      </header>

      {/* Tira com as abas dos documentos */}
      <div className="border-b border-line bg-canvas">
        <div className="mx-auto max-w-6xl px-5 py-4 lg:px-8">
          <LegalTabs />
        </div>
      </div>

      {/* Conteúdo */}
      <main className="flex-1">
        <div className="mx-auto max-w-6xl px-5 py-12 lg:px-8 lg:py-16">{children}</div>
      </main>

      {/* Rodapé */}
      <footer className="border-t border-line bg-canvas py-10">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-5 text-sm lg:flex-row lg:px-8">
          <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-2 text-muted">
            <Link href="/" className="rounded transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">Início</Link>
            <Link href="/privacidade" className="rounded transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">Política de Privacidade</Link>
            <Link href="/termos" className="rounded transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">Termos de Uso</Link>
            <Link href="/login" className="rounded transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">Entrar</Link>
            <Link href="/cadastro" className="rounded transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-canvas">Criar conta</Link>
          </div>
          <span className="flex items-center gap-1.5 text-xs text-faint">
            © {new Date().getFullYear()} Ophex <IconHeart className="h-3.5 w-3.5 text-danger" />
          </span>
        </div>
      </footer>
    </div>
  );
}
