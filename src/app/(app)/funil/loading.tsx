import { FunilSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). O Funil roda ~7
// consultas sequenciais (pipelines, etapas, etiquetas, equipe, lista de contatos,
// mapa de etiquetas). Espelha a moldura do quadro para a troca não dar salto.
export default function Loading() {
  return <FunilSkeleton />;
}
