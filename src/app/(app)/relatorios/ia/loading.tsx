import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). O desempenho da IA
// soma ~7 agregações e mostra duas faixas de indicadores (4+4); a moldura entra
// sem salto enquanto o conteúdo real carrega.
export default function Loading() {
  return <ReportSkeleton tiles={8} rows={4} />;
}
