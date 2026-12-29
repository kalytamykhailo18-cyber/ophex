import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). Financeiro é página
// de topo (cabeçalho com ícone, sem migalha), então o esqueleto não mostra link de
// voltar.
export default function Loading() {
  return <ReportSkeleton tiles={4} rows={7} back={false} />;
}
