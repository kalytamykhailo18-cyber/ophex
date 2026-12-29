import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense) para Agenda e ocupação.
export default function Loading() {
  return <ReportSkeleton tiles={4} rows={6} />;
}
