import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). Indicadores clínicos
// somam ~10 agregações; mostra a moldura enquanto o conteúdo real entra.
export default function Loading() {
  return <ReportSkeleton tiles={4} rows={6} />;
}
