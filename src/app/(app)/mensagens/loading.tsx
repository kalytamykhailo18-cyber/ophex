import { InboxSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). O inbox roda ~14
// agregações (conversas, não lidas, responsáveis, etiquetas, filtros). Usa a mesma
// moldura de duas colunas para a troca não empurrar o layout.
export default function Loading() {
  return <InboxSkeleton />;
}
