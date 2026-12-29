import { BoardSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). Tarefas roda ~10
// agregações (3 colunas + checklist + comentários por cartão). Quadro de 3 colunas.
export default function Loading() {
  return <BoardSkeleton columns={3} cards={3} />;
}
