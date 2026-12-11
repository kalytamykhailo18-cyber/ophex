import { requireUser, requireCap } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";
import CopilotPanel from "@/components/copiloto/CopilotPanel";

export const metadata = { title: "Copiloto" };

export default async function CopilotoPage() {
  const user = await requireUser();
  // §8.5: o copiloto é da equipe e com permissão. Exige acesso a pacientes.
  await requireCap(user, "patients.view");

  return (
    <div>
      <PageHeader
        title="Copiloto da equipe"
        subtitle="Busque um contato, veja a próxima ação e peça um resumo do prontuário. Tudo dentro do seu acesso; nada é enviado ao paciente por aqui."
      />
      <CopilotPanel />
    </div>
  );
}
