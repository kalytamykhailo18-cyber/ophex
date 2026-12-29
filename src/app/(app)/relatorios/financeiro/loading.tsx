import { ReportSkeleton } from "@/components/Skeleton";

// Estado de carregamento instantâneo (streaming via Suspense). O relatório
// financeiro soma ~10 agregações (receita, a receber, inadimplência, por forma de
// pagamento); mostra a moldura enquanto o conteúdo real entra.
export default function Loading() {
  return <ReportSkeleton tiles={4} rows={6} />;
}
