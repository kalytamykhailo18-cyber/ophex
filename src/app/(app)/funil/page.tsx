import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";
import FunilBoard from "@/components/funil/FunilBoard";

export default async function FunilPage() {
  const user = await requireUser();
  await requireCap(user, "crm.view");

  const list = await db
    .select({
      id: patients.id,
      name: patients.name,
      stage: patients.stage,
      source: patients.source,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt)))
    .orderBy(asc(patients.sortOrder), asc(patients.name));

  return (
    <div>
      <PageHeader
        title="Funil de pacientes"
        subtitle="Arraste os cartões entre as etapas ou reordene dentro da coluna por prioridade."
      />
      <FunilBoard initial={list} />
    </div>
  );
}
