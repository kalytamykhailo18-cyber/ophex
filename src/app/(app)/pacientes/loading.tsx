import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). A lista roda ~9
// agregações (contagens, filtros, etiquetas). Página de topo (cabeçalho com ícone,
// sem migalha) e sem indicadores KPI, então: back=false, tiles=0.
export default function Loading() {
  return <ReportSkeleton tiles={0} rows={8} back={false} />;
}
