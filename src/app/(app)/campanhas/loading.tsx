import { Skeleton } from "@/components/Skeleton";

// Estado de carregamento da rota (contrato §"Route load"). A lista de campanhas
// bloqueia a 1ª pintura: além de tags/campos/fontes e campanhas, avalia a contagem
// AO VIVO de cada público salvo (Promise.all, mas uma consulta por público), então a
// latência cresce com o nº de públicos. Espelha a moldura real: cabeçalho com chip de
// ícone + ação + seção de campanhas (linhas) + bloco do construtor de público (card
// de formulário) + públicos salvos (cards) → troca sem salto de layout.
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      {/* Cabeçalho: chip de ícone + título/subtítulo + botão de ação */}
      <div className="mb-6 flex items-start justify-between gap-3" aria-hidden>
        <div className="flex items-start gap-3">
          <Skeleton className="mt-0.5 h-10 w-10 shrink-0 rounded-xl" />
          <div>
            <Skeleton className="h-7 w-44" />
            <Skeleton className="mt-2 h-4 w-80 max-w-full" />
          </div>
        </div>
        <Skeleton className="h-9 w-32 rounded-lg" />
      </div>

      {/* Seção de campanhas (linhas compactas) */}
      <div className="mb-6" aria-hidden>
        <Skeleton className="mb-2 h-4 w-28" />
        <div className="space-y-1.5">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="card flex items-center justify-between gap-3 px-4 py-2.5">
              <Skeleton className="h-3.5 w-40" />
              <Skeleton className="h-5 w-20 rounded-full" />
            </div>
          ))}
        </div>
      </div>

      {/* Construtor de público (card de formulário) */}
      <div className="mb-6" aria-hidden>
        <Skeleton className="mb-2 h-4 w-28" />
        <div className="card card-pad space-y-3">
          <Skeleton className="h-9 w-full rounded-lg" />
          <Skeleton className="h-9 w-2/3 rounded-lg" />
          <div className="flex flex-wrap gap-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-8 w-28 rounded-lg" />
            ))}
          </div>
          <Skeleton className="h-9 w-36 rounded-lg" />
        </div>
      </div>

      {/* Públicos salvos (cards com contagem) */}
      <Skeleton className="mb-2 h-4 w-32" aria-hidden />
      <div className="space-y-2" aria-hidden>
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="card card-pad">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-2">
                <div className="flex items-center gap-2">
                  <Skeleton className="h-4 w-36" />
                  <Skeleton className="h-5 w-24 rounded-full" />
                </div>
                <Skeleton className="h-3 w-56 max-w-full" />
              </div>
              <div className="flex shrink-0 gap-2">
                <Skeleton className="h-8 w-16 rounded-lg" />
                <Skeleton className="h-8 w-28 rounded-lg" />
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
