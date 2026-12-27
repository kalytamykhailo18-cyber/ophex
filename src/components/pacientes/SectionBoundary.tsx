"use client";

import { Component, type ReactNode } from "react";
import { useRouter } from "next/navigation";

// Fallback de erro de UMA seção (contrato de UX §134: cada leitura tem seu
// estado de erro, com "Tentar novamente", e o resto da página continua). O
// botão chama router.refresh() para re-executar o render no servidor (e refazer
// a consulta que falhou) e reseta a fronteira para tentar renderizar de novo.
function SectionError({ label, onReset }: { label?: string; onReset: () => void }) {
  const router = useRouter();
  return (
    <div className="card card-pad" role="alert" data-section-error>
      <p className="text-sm font-medium text-ink">Não foi possível carregar {label ?? "esta seção"}.</p>
      <p className="mt-0.5 text-xs text-muted">O restante da página continua funcionando.</p>
      <button
        type="button"
        className="btn btn-sm btn-outline mt-2"
        onClick={() => {
          router.refresh();
          onReset();
        }}
      >
        Tentar novamente
      </button>
    </div>
  );
}

// Fronteira de erro por seção (precisa ser class component — error boundaries
// não existem como hook). Envolve o <Suspense> da seção; um erro lançado por um
// server component da seção sobe até aqui e é isolado, sem derrubar a página.
export class SectionBoundary extends Component<
  { children: ReactNode; label?: string; silent?: boolean },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      // `silent`: seção opcional (ex.: indicador de duplicados) some em caso de
      // erro em vez de mostrar um cartão de erro.
      if (this.props.silent) return null;
      return <SectionError label={this.props.label} onReset={() => this.setState({ hasError: false })} />;
    }
    return this.props.children;
  }
}
