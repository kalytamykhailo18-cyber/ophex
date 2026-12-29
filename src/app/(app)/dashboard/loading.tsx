import { DashboardSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). O Painel resolve o
// layout do usuário e roda várias agregações (agenda do dia, funil, receita);
// mostra a moldura dos blocos enquanto o conteúdo real entra, sem salto.
export default function Loading() {
  return <DashboardSkeleton />;
}
