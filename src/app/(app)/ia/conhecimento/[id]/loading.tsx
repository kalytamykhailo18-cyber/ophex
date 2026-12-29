import { Skeleton, SkeletonPageHeader } from "@/components/Skeleton";

// Estado de carregamento da rota (contrato §"Route load"). O detalhe da coleção de
// conhecimento bloqueia a 1ª pintura em ~7 leituras (coleção + fontes + plano +
// totais + agentes + atribuições) sem streaming. Espelha a moldura real:
// cabeçalho-voltar + grade lg:grid-cols-3 (col principal col-span-2 = título "Fontes"
// + cards de fonte; lateral = cards de adicionar fonte / atribuir agentes) → troca
// sem salto de layout.
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <SkeletonPageHeader back />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3" aria-hidden>
        <div className="space-y-3 lg:col-span-2">
          <Skeleton className="h-4 w-20" />
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="card card-pad">
              <div className="flex flex-wrap items-center gap-2">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-5 w-16 rounded-full" />
                <Skeleton className="h-5 w-20 rounded-full" />
              </div>
              <Skeleton className="mt-2 h-3 w-56 max-w-full" />
            </div>
          ))}
        </div>
        <div className="space-y-5">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="card card-pad">
              <Skeleton className="h-4 w-32" />
              <div className="mt-3 space-y-2">
                {Array.from({ length: 3 }).map((_, j) => (
                  <Skeleton key={j} className="h-3.5 w-full" />
                ))}
                <Skeleton className="h-9 w-28 rounded-lg" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
