import { requireUser, requireCap } from "@/lib/guard";
import { isClinicalRole } from "@/lib/referrals";
import PageHeader from "@/components/PageHeader";
import CopilotPanel from "@/components/copiloto/CopilotPanel";
import { IconSparkles } from "@/components/icons";

export const metadata = { title: "Copiloto" };

export default async function CopilotoPage() {
  const user = await requireUser();
  // §8.5: o copiloto é da equipe e com permissão. Exige acesso a pacientes.
  await requireCap(user, "patients.view");
  // Conteúdo clínico (resumo do prontuário, Dx na busca) só para acesso clínico,
  // igual ao prontuário. A recepção/gerente usam o copiloto para CRM e próxima ação.
  const canClinical = isClinicalRole(user.role);

  return (
    <div className="stagger">
      <PageHeader
        Icon={IconSparkles}
        iconColor="#9333ea"
        title="Copiloto da equipe"
        subtitle="Busque um contato, veja a próxima ação e peça um resumo do prontuário. Tudo dentro do seu acesso; nada é enviado ao paciente por aqui."
      />
      <CopilotPanel canClinical={canClinical} />
    </div>
  );
}
