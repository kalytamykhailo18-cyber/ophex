import { Skeleton, SkeletonPageHeader } from "@/components/Skeleton";

// Estado de carregamento da rota (contrato §"Route load"). O transcrito anotado da
// conversa de IA bloqueia a 1ª pintura (conversa + turnos + coleções) sem streaming.
// Espelha a moldura real: container max-w-4xl + cabeçalho-voltar + linha de badges
// (desfecho/guardrail/erro) + grade lg:grid-cols-3 (col principal col-span-2 =
// cards do transcrito; lateral = cards de ações corretivas) → troca sem salto.
export default function Loading() {
  return (
    <div className="mx-auto max-w-4xl" aria-busy="true" aria-label="Carregando">
      <SkeletonPageHeader back />
      <div className="mb-4 flex flex-wrap gap-2" aria-hidden>
        <Skeleton className="h-6 w-24 rounded-full" />
        <Skeleton className="h-6 w-28 rounded-full" />
      </div>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3" aria-hidden>
        <div className="space-y-3 lg:col-span-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="card p-4">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="mt-2 h-3.5 w-full" />
              <Skeleton className="mt-1.5 h-3.5 w-4/5" />
            </div>
          ))}
        </div>
        <div className="space-y-4">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i} className="card card-pad">
              <Skeleton className="h-4 w-28" />
              <div className="mt-3 space-y-2">
                {Array.from({ length: 3 }).map((_, j) => (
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
