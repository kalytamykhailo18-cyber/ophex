import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento da rota (contrato §"Route load"). O detalhe da campanha
// bloqueia em várias leituras sequenciais (campanha + público + modelo + estatísticas
// + contagem + destinatários) sem streaming, então espelhamos a moldura real:
// cabeçalho com voltar + 4 indicadores (grid-cols-2 sm:grid-cols-4, que também são os
// filtros) + a lista de entrega por contato. Sem linha de chips própria (os
// indicadores fazem esse papel), por isso filters={false}.
export default function Loading() {
  return <ReportSkeleton back filters={false} tiles={4} rows={6} />;
}
