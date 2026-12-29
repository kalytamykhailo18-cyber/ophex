import { Skeleton, SkeletonPageHeader } from "@/components/Skeleton";

// Estado de carregamento da rota (contrato §"Route load"). A página bloqueia a
// primeira pintura em várias leituras (profissionais + regras da clínica + um
// Promise.all de 5 + a pré-visualização da semana, que calcula freeSlots por ~7
// dias) sem streaming — e recomputa a cada troca de profissional/data pelo formulário
// GET, então o skeleton ajuda repetidamente. Espelha a moldura real: cabeçalho +
// linha de filtros (profissional/data/Ver) + card de regras + grade lg:grid-cols-3
// (coluna principal col-span-2 + coluna lateral) → troca sem salto de layout.
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <SkeletonPageHeader back={false} />
      {/* Linha de filtros (profissional + data + Ver) */}
      <div className="mb-5 flex flex-wrap items-end gap-3" aria-hidden>
        <div className="space-y-1.5">
          <Skeleton className="h-3 w-20" />
          <Skeleton className="h-9 w-48 rounded-lg" />
        </div>
        <div className="space-y-1.5">
          <Skeleton className="h-3 w-28" />
          <Skeleton className="h-9 w-40 rounded-lg" />
        </div>
        <Skeleton className="h-9 w-16 rounded-lg" />
      </div>
      {/* Card de regras da clínica */}
      <div className="card card-pad mb-5" aria-hidden>
        <Skeleton className="h-4 w-56" />
        <Skeleton className="mt-2 h-3 w-72 max-w-full" />
        <div className="mt-4 flex flex-wrap gap-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <Skeleton key={i} className="h-9 w-32 rounded-lg" />
          ))}
        </div>
      </div>
      {/* Grade principal (horários/bloqueios) + lateral (prévia da semana/salas/feriados) */}
      <div className="grid gap-5 lg:grid-cols-3" aria-hidden>
        <div className="space-y-5 lg:col-span-2">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="card card-pad">
              <Skeleton className="h-4 w-40" />
              <div className="mt-3 divide-y divide-line">
                {Array.from({ length: 5 }).map((_, j) => (
                  <div key={j} className="flex items-center justify-between gap-3 py-2.5">
                    <Skeleton className="h-3.5 w-24" />
                    <Skeleton className="h-8 w-40 rounded-lg" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="space-y-5">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="card card-pad">
              <Skeleton className="h-4 w-32" />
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
