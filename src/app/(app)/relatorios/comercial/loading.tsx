import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). O funil roda ~10
// agregações; sem isto a navegação ficava em branco até o servidor responder.
export default function Loading() {
  return <ReportSkeleton tiles={4} rows={7} />;
}
