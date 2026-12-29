import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). Produtividade da
// equipe soma ~9 agregações por pessoa/time.
export default function Loading() {
  return <ReportSkeleton tiles={4} rows={7} />;
}
