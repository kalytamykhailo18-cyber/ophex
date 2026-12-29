import { Skeleton } from "@/components/Skeleton";

// Estado de carregamento da rota (contrato §"Route load"). O prontuário bloqueia a
// 1ª pintura num Promise.all de 12 leituras (problemas, medicações, atendimentos,
// consultas, acessos, receitas, exames, procedimentos, documentos, serviços,
// encaminhamentos, alvos) sem streaming; é aberto o tempo todo pelos profissionais.
// Espelha a moldura real: link voltar + faixa de segurança + grade lg:grid-cols-3
// (col principal col-span-2 = título + ações + chips de filtro + linha do tempo
// clínica; lateral = cards de resumo) → troca sem salto de layout.
export default function Loading() {
  return (
    <div aria-busy="true" aria-label="Carregando">
      <Skeleton className="h-3.5 w-28" aria-hidden />
      {/* Faixa de segurança (alergias/alertas) */}
      <div className="mt-3" aria-hidden>
        <Skeleton className="h-10 w-full rounded-xl" />
      </div>
      <div className="mt-5 grid gap-5 lg:grid-cols-3" aria-hidden>
        <div className="space-y-4 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Skeleton className="h-4 w-40" />
            <div className="flex items-center gap-2">
              <Skeleton className="h-8 w-40 rounded-lg" />
              <Skeleton className="h-8 w-32 rounded-lg" />
            </div>
          </div>
          {/* Chips de filtro por tipo */}
          <div className="flex flex-wrap gap-1.5">
            {Array.from({ length: 6 }).map((_, i) => (
              <Skeleton key={i} className="h-7 w-20 rounded-full" />
            ))}
          </div>
          {/* Linha do tempo clínica */}
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="card card-pad">
              <div className="flex items-center justify-between gap-2">
                <Skeleton className="h-3.5 w-48" />
                <Skeleton className="h-3 w-20" />
              </div>
              <Skeleton className="mt-2 h-3 w-full" />
              <Skeleton className="mt-1.5 h-3 w-4/5" />
            </div>
          ))}
        </div>
        <div className="space-y-4">
          {Array.from({ length: 3 }).map((_, i) => (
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
