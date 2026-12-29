import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). Lotes de convênio:
// tabela sem linha de indicadores. Página de topo: back=false, tiles=0.
export default function Loading() {
  return <ReportSkeleton tiles={0} rows={6} back={false} />;
}
