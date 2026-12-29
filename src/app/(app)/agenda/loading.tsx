import { AgendaSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). Agenda roda ~7
// agregações (grade do dia + listas laterais). Layout de 3 colunas.
export default function Loading() {
  return <AgendaSkeleton />;
}
