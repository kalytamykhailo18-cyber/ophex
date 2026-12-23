import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import { getAssignmentSettings } from "@/lib/assignment-server";
import { ASSIGNMENT_MODE_LABEL } from "@/lib/assignment";
import PageHeader from "@/components/PageHeader";
import LeadForm from "@/components/LeadForm";

export const metadata = { title: "Novo contato" };

export default async function NovoLeadPage({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "inbox.view");
  const { err } = await searchParams;
  const settings = await getAssignmentSettings(user.companyId);

  return (
    <div className="mx-auto max-w-lg">
      <PageHeader title="Novo contato" subtitle="Registre um lead que chegou por telefone ou balcão. Ele entra no inbox e segue a regra de distribuição." />
      <Link href="/mensagens" className="mb-3 inline-block text-sm font-medium text-muted hover:text-brand">← Voltar ao inbox</Link>

      {err === "dados" && <div className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Informe nome e telefone.</div>}
      {err === "clinica" && <div className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Nenhuma clínica configurada para receber o contato.</div>}

      <LeadForm assignmentLabel={ASSIGNMENT_MODE_LABEL[settings.mode]} />
    </div>
  );
}
