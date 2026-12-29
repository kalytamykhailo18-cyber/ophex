import { Skeleton, SkeletonPageHeader } from "@/components/Skeleton";

// Estado de carregamento da rota (contrato §"Route load"). O detalhe do agendamento
// bloqueia a 1ª pintura em ~12 leituras (núcleo + convênios/planos + cobranças +
// guias + freeSlots de remarcação + salas + campos personalizados) sem streaming.
// Espelha a moldura real: cabeçalho-voltar + linha de badges de status + grade
// lg:grid-cols-3 (coluna principal col-span-2 = card de detalhes com dl 2 colunas +
// card de status/ações; lateral = 2 cards) → troca sem salto de layout.
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <SkeletonPageHeader back />
      {/* Linha de badges (status + chegada) */}
      <div className="mb-4 flex flex-wrap gap-2" aria-hidden>
        <Skeleton className="h-6 w-28 rounded-full" />
        <Skeleton className="h-6 w-32 rounded-full" />
      </div>
      <div className="grid gap-5 lg:grid-cols-3" aria-hidden>
        <div className="space-y-5 lg:col-span-2">
          {/* Card de detalhes: título + dl de 2 colunas + linha de ações */}
          <div className="card card-pad">
            <Skeleton className="h-4 w-24" />
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className={i === 5 ? "sm:col-span-2" : undefined}>
                  <Skeleton className="h-3 w-16" />
                  <Skeleton className="mt-1.5 h-3.5 w-32" />
                </div>
              ))}
            </div>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-8 w-32 rounded-lg" />
              ))}
            </div>
          </div>
          {/* Card de status / ações do ciclo de vida */}
          <div className="card card-pad">
            <Skeleton className="h-4 w-32" />
            <div className="mt-3 flex flex-wrap gap-2">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-8 w-28 rounded-lg" />
              ))}
            </div>
          </div>
        </div>
        <div className="space-y-5">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="card card-pad">
              <Skeleton className="h-4 w-28" />
              <div className="mt-3 space-y-2">
                {Array.from({ length: 4 }).map((_, j) => (
                  <Skeleton key={j} className="h-3.5 w-full" />
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
