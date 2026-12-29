import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). Contas e conciliação
// soma ~7 agregações (a receber, a pagar, conciliação). Página de topo (sem migalha):
// back=false. Linha de indicadores + tabela.
export default function Loading() {
  return <ReportSkeleton tiles={4} rows={6} back={false} />;
}
