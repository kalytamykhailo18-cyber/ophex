import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics as clinicsTable } from "@/db/schema";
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

  // Nível empresa (sem clínica fixa) escolhe a unidade do lead quando há mais de
  // uma; usuário preso a uma clínica não vê o seletor (vai sempre para a dele).
  const clinicList = user.clinicId
    ? []
    : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId)).orderBy(asc(clinicsTable.name));

  return (
    <div className="mx-auto max-w-lg stagger">
      <PageHeader title="Novo contato" subtitle="Registre um lead que chegou por telefone ou balcão. Ele entra no inbox e segue a regra de distribuição." />
      <Link href="/mensagens" className="link mb-3 inline-block text-sm font-medium">← Voltar ao inbox</Link>

      {err === "dados" && <div className="anim-field mb-3 rounded-lg border border-warn/30 bg-warn-50 p-2 text-sm text-warn">Informe nome e telefone.</div>}
      {err === "clinica" && <div className="anim-field mb-3 rounded-lg border border-warn/30 bg-warn-50 p-2 text-sm text-warn">Nenhuma clínica configurada para receber o contato.</div>}

      <LeadForm assignmentLabel={ASSIGNMENT_MODE_LABEL[settings.mode]} clinics={clinicList} showClinic={clinicList.length > 1} />
    </div>
  );
}
