import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). Guias TISS: linha de
// indicadores (3) + tabela de guias. Página de topo: back=false.
export default function Loading() {
  return <ReportSkeleton tiles={3} rows={7} back={false} />;
}
