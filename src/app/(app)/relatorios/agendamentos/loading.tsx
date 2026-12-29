import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense) para a lista de
// agendamentos do relatório.
export default function Loading() {
  return <ReportSkeleton tiles={4} rows={8} />;
}
