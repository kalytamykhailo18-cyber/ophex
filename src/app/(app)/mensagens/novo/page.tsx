import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import { createLead } from "@/lib/actions/assignment";
import { getAssignmentSettings } from "@/lib/assignment-server";
import { ASSIGNMENT_MODE_LABEL } from "@/lib/assignment";
import PageHeader from "@/components/PageHeader";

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

      <form action={createLead} className="card card-pad space-y-3" data-lead-form>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted" htmlFor="name">Nome do contato</label>
          <input id="name" name="name" type="text" className="input w-full" placeholder="Ex.: Maria Oliveira" aria-label="Nome do contato" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-muted" htmlFor="phone">Telefone</label>
          <input id="phone" name="phone" type="text" className="input w-full" placeholder="(11) 90000-0000" aria-label="Telefone" />
        </div>
        <p className="text-xs text-faint">Distribuição atual: {ASSIGNMENT_MODE_LABEL[settings.mode]}. <Link href="/configuracoes/distribuicao" className="text-brand">Alterar</Link></p>
        <button type="submit" className="btn btn-primary">Registrar contato</button>
      </form>
    </div>
  );
}
