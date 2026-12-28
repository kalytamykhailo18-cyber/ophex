import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";
import ImportWizard from "@/components/configuracoes/ImportWizard";

export const metadata = { title: "Importar dados" };

export default async function ImportarPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  return (
    <div className="stagger">
      <PageHeader
        title="Importar dados"
        subtitle="Traga pacientes, serviços e profissionais de uma planilha CSV. Duplicados são ignorados; você pode rodar de novo com segurança."
      >
        <Link href="/configuracoes" className="btn btn-outline">Voltar</Link>
      </PageHeader>
      <ImportWizard />
    </div>
  );
}
