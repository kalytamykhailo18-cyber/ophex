// Primitivo de esqueleto de carregamento (contrato de UX global, spec §"Route
// load" e os quatro estados de cada leitura). Puro/apresentacional: pode ser usado
// tanto em server components (ex.: loading.tsx) quanto dentro de áreas client.
// Use blocos com a mesma forma do conteúdo real (linhas/cards), nunca um spinner
// de página inteira.

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`animate-pulse rounded-md bg-surface-2 ${className}`} />;
}

// Algumas linhas de texto placeholder (a última mais curta, como um parágrafo).
export function SkeletonText({ lines = 3, className = "" }: { lines?: number; className?: string }) {
  return (
    <div className={`space-y-2 ${className}`} aria-hidden>
      {Array.from({ length: lines }).map((_, i) => (
        <Skeleton key={i} className={`h-3.5 ${i === lines - 1 ? "w-2/3" : "w-full"}`} />
      ))}
    </div>
  );
}

// Um card placeholder (cabeçalho curto + linhas), na mesma moldura dos cards reais.
export function SkeletonCard({ className = "" }: { className?: string }) {
  return (
    <div className={`card p-4 ${className}`} aria-hidden>
      <Skeleton className="h-4 w-1/3" />
      <div className="mt-3 space-y-2">
        <Skeleton className="h-3 w-full" />
        <Skeleton className="h-3 w-5/6" />
      </div>
    </div>
  );
}

// Cabeçalho de página placeholder (mesma altura/ritmo do PageHeader real: migalha
// opcional + título + subtítulo), para que a troca para o conteúdo real não empurre
// o layout.
export function SkeletonPageHeader({ back = true }: { back?: boolean }) {
  return (
    <div className="mb-6" aria-hidden>
      {back ? <Skeleton className="mb-2 h-3.5 w-28" /> : null}
      <Skeleton className="h-7 w-64" />
      <Skeleton className="mt-2 h-4 w-80 max-w-full" />
    </div>
  );
}

// Esqueleto de relatório/listagem pesada (contrato §"Route load"): cabeçalho +
// linha de filtros + grade de indicadores + bloco de tabela. É a mesma moldura das
// páginas de relatório (PageHeader, chips de filtro, grid-cols-2 sm:grid-cols-4,
// table-wrap), então o conteúdo real entra sem salto de layout. `tiles` e `rows`
// ajustam a forma por rota.
export function ReportSkeleton({
  tiles = 4,
  rows = 6,
  back = true,
  filters = true,
}: {
  tiles?: number;
  rows?: number;
  back?: boolean;
  filters?: boolean;
}) {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <SkeletonPageHeader back={back} />
      {/* Linha de filtros (chips) */}
      {filters ? (
        <div className="mb-5 flex flex-wrap gap-2" aria-hidden>
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-8 w-20 rounded-full" />
          ))}
        </div>
      ) : null}
      {/* Grade de indicadores (oculta quando tiles=0) */}
      {tiles > 0 ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-hidden>
          {Array.from({ length: tiles }).map((_, i) => (
            <div key={i} className="card p-4">
              <Skeleton className="h-3 w-2/3" />
              <Skeleton className="mt-3 h-6 w-1/2" />
            </div>
          ))}
        </div>
      ) : null}
      {/* Bloco de tabela */}
      <div className="mt-6 overflow-hidden rounded-2xl border border-line bg-surface" aria-hidden>
        <div className="border-b border-line px-4 py-3">
          <Skeleton className="h-4 w-40" />
        </div>
        <div className="divide-y divide-line">
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="flex items-center gap-4 px-4 py-3">
              <Skeleton className="h-4 flex-1" />
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-4 w-16" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// Esqueleto do inbox de mensagens (contrato §"Route load"). Reproduz a moldura de
// duas colunas em altura fixa (lista de conversas lg:w-[21rem] + painel da thread),
// para que o conteúdo real entre sem salto. O cabeçalho só aparece em lg, como na
// página. Carrega 14 agregações no servidor.
export function InboxSkeleton() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <div className="mb-6 hidden lg:block" aria-hidden>
        <Skeleton className="h-7 w-48" />
        <Skeleton className="mt-2 h-4 w-64" />
      </div>
      <div
        className="flex h-[calc(100dvh-6.25rem)] min-h-[28rem] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-card)] lg:h-[calc(100dvh-9rem)] lg:flex-row"
        aria-hidden
      >
        {/* Coluna de conversas */}
        <div className="flex min-w-0 flex-1 flex-col lg:w-[21rem] lg:flex-none lg:border-r lg:border-line">
          <div className="border-b border-line px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-6 w-24 rounded-lg" />
            </div>
            <Skeleton className="mt-2 h-8 w-full rounded-lg" />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-6 w-16 rounded-lg" />
              ))}
            </div>
          </div>
          <div className="flex-1 overflow-hidden">
            {Array.from({ length: 7 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 border-b border-line px-4 py-3">
                <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                <div className="min-w-0 flex-1">
                  <Skeleton className="h-3.5 w-2/3" />
                  <Skeleton className="mt-1.5 h-3 w-5/6" />
                </div>
              </div>
            ))}
          </div>
        </div>
        {/* Painel da thread (vazio enquanto carrega, como o estado sem seleção) */}
        <div className="hidden flex-1 items-center justify-center lg:flex">
          <Skeleton className="h-3.5 w-48" />
        </div>
      </div>
    </div>
  );
}

// Esqueleto do Painel (contrato §"Route load"). Página de entrada pós-login, com
// cabeçalho (chip de ícone + saudação) + grade de blocos configuráveis na MESMA
// grade (grid-cols-1 sm:grid-cols-2 lg:grid-cols-4). `tiles` aproxima a contagem
// típica; alturas aproximadas (os blocos reais variam entre indicador e lista).
export function DashboardSkeleton({ tiles = 4 }: { tiles?: number }) {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <div className="mb-6 flex items-start gap-3" aria-hidden>
        <Skeleton className="mt-0.5 h-10 w-10 shrink-0 rounded-xl" />
        <div>
          <Skeleton className="h-7 w-48" />
          <Skeleton className="mt-2 h-4 w-64 max-w-full" />
        </div>
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-hidden>
        {Array.from({ length: tiles }).map((_, i) => (
          <div key={i} className="card p-4">
            <Skeleton className="h-3 w-2/3" />
            <Skeleton className="mt-3 h-6 w-1/2" />
            <div className="mt-4 space-y-2">
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-5/6" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Esqueleto do Funil (contrato §"Route load"). Espelha a moldura do FunilBoard:
// cabeçalho + linha de filtros (chips) + colunas por etapa com a MESMA grade
// responsiva (flex+scroll no mobile, lg:grid repeat(N)), colunas rounded-2xl
// bg-surface-2 com cabeçalho (ponto + rótulo + contador) e cartões — troca sem
// salto. `cols` aproxima a contagem típica de etapas (5) por ser por-tenant.
export function FunilSkeleton({ cols = 5, cards = 3 }: { cols?: number; cards?: number }) {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <div className="mb-6" aria-hidden>
        <Skeleton className="h-7 w-28" />
        <Skeleton className="mt-2 h-4 w-72 max-w-full" />
      </div>
      {/* Linha de filtros (chips), como as abas de responsável/etiqueta */}
      <div className="mb-4 flex flex-wrap gap-2" aria-hidden>
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-7 w-20 rounded-full" />
        ))}
      </div>
      <div
        className="flex gap-4 overflow-x-auto pb-2 lg:grid lg:pb-0 lg:[grid-template-columns:repeat(var(--funil-cols),minmax(180px,1fr))]"
        style={{ "--funil-cols": String(cols) } as React.CSSProperties}
        aria-hidden
      >
        {Array.from({ length: cols }).map((_, c) => (
          <div key={c} className="flex w-[82%] shrink-0 flex-col rounded-2xl border border-line bg-surface-2 p-2.5 sm:w-[47%] lg:w-auto lg:shrink">
            <div className="mb-2.5 flex items-center justify-between px-1.5 pt-1">
              <span className="flex items-center gap-2">
                <Skeleton className="h-2 w-2 rounded-full" />
                <Skeleton className="h-3 w-20" />
              </span>
              <Skeleton className="h-4 w-6 rounded-full" />
            </div>
            <div className="space-y-2">
              {Array.from({ length: cards }).map((_, i) => (
                <div key={i} className="rounded-xl border border-line bg-surface p-3">
                  <div className="flex items-center gap-2.5">
                    <Skeleton className="h-8 w-8 rounded-full" />
                    <Skeleton className="h-3.5 flex-1" />
                  </div>
                  <Skeleton className="mt-2 h-3 w-1/2" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Esqueleto de quadro em colunas (contrato §"Route load"), p/ Tarefas: cabeçalho de
// topo + 3 colunas (A fazer / Em andamento / Concluídas) com cartões. Mesma moldura
// (grid-cols-1 md:grid-cols-3, colunas rounded-xl bg-surface-2) → troca sem salto.
export function BoardSkeleton({ columns = 3, cards = 3 }: { columns?: number; cards?: number }) {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <div className="mb-6" aria-hidden>
        <Skeleton className="h-7 w-40" />
        <Skeleton className="mt-2 h-4 w-72 max-w-full" />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3" aria-hidden>
        {Array.from({ length: columns }).map((_, c) => (
          <div key={c} className="rounded-xl border border-line bg-surface-2 p-3">
            <div className="mb-2 flex items-center justify-between px-1">
              <Skeleton className="h-4 w-24" />
              <Skeleton className="h-5 w-6 rounded-md" />
            </div>
            <div className="space-y-2">
              {Array.from({ length: cards }).map((_, i) => (
                <div key={i} className="card p-3">
                  <Skeleton className="h-3.5 w-5/6" />
                  <Skeleton className="mt-2 h-3 w-1/2" />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// Esqueleto da Agenda (contrato §"Route load"): cabeçalho de topo + layout de 3
// colunas (grade do dia ocupa ~2/3, lista lateral ~1/3), espelhando a página real.
export function AgendaSkeleton() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <div className="mb-6" aria-hidden>
        <Skeleton className="h-7 w-32" />
        <Skeleton className="mt-2 h-4 w-64 max-w-full" />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3" aria-hidden>
        {/* Grade do dia */}
        <div className="lg:col-span-2">
          <div className="card p-0">
            <div className="border-b border-line px-4 py-3">
              <Skeleton className="h-4 w-40" />
            </div>
            <div className="space-y-3 p-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="flex items-center gap-3">
                  <Skeleton className="h-3 w-10 shrink-0" />
                  <Skeleton className="h-10 flex-1 rounded-lg" />
                </div>
              ))}
            </div>
          </div>
        </div>
        {/* Lista lateral */}
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="card p-4">
              <Skeleton className="h-3.5 w-2/3" />
              <Skeleton className="mt-2 h-3 w-1/2" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
