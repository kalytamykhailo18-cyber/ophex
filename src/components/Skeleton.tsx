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
