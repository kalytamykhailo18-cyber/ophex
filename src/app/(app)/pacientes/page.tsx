import Link from "next/link";
import { and, asc, eq, ilike, isNull, or } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { getDefaultPipeline, listStages, stageLabelMap } from "@/lib/pipelines-server";
import { colorBadge } from "@/lib/pipelines";
import { formatPhone } from "@/lib/format";
import PatientForm from "@/components/PatientForm";
import PatientFilters from "@/components/pacientes/PatientFilters";
import PageHeader from "@/components/PageHeader";
import { IconUsers } from "@/components/icons";

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export default async function PacientesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; stage?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "patients.view");
  const { q, stage } = await searchParams;
  const query = (q ?? "").trim();

  // Etapas do funil padrão para o filtro, e o mapa de rótulos/cores para a lista.
  const def = await getDefaultPipeline(user);
  const defStages = def ? await listStages(user, def.id, { activeOnly: true }) : [];
  const stageOptions = defStages.map((s) => ({ value: s.key, label: s.label }));
  const labels = await stageLabelMap(user);
  const stageFilter = stageOptions.some((o) => o.value === stage) ? (stage as string) : "";

  // Contatos arquivados somem das listas ativas (spec 5.3), mas o registro fica.
  const conditions = [tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt)];
  if (query) {
    conditions.push(
      or(
        ilike(patients.name, `%${query}%`),
        ilike(patients.phone, `%${query}%`),
        ilike(patients.email, `%${query}%`),
      )!,
    );
  }
  if (stageFilter) {
    conditions.push(eq(patients.stage, stageFilter));
  }

  const [list, clinicOpts, total] = await Promise.all([
    db
      .select({
        id: patients.id,
        name: patients.name,
        phone: patients.phone,
        stage: patients.stage,
        clinicName: clinics.name,
      })
      .from(patients)
      .innerJoin(clinics, eq(patients.clinicId, clinics.id))
      .where(and(...conditions))
      .orderBy(asc(patients.name)),
    db
      .select({ id: clinics.id, name: clinics.name })
      .from(clinics)
      .where(eq(clinics.companyId, user.companyId))
      .orderBy(asc(clinics.name)),
    db
      .select({ id: patients.id })
      .from(patients)
      .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt))),
  ]);
  const totalCount = total.length;

  return (
    <div>
      <PageHeader title="Pacientes" subtitle={`${totalCount} ${totalCount === 1 ? "paciente cadastrado" : "pacientes cadastrados"}`} />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {totalCount > 0 ? <PatientFilters q={query} stage={stageFilter} stageOptions={stageOptions} /> : null}

          {totalCount === 0 ? (
            <div className="empty">
              <IconUsers className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhum paciente ainda</p>
              <p className="mt-1 text-xs text-muted">Cadastre o primeiro paciente no formulário ao lado.</p>
            </div>
          ) : list.length === 0 ? (
            <div className="empty">
              <IconUsers className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhum paciente encontrado</p>
              <p className="mt-1 text-xs text-muted">Ajuste a busca ou o filtro de etapa.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table className="w-full">
                <thead className="t-head">
                  <tr>
                    <th>Paciente</th>
                    <th>Etapa</th>
                    <th>WhatsApp</th>
                    <th>Clínica</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((p) => (
                    <tr key={p.id} className="t-row">
                      <td>
                        <Link href={`/pacientes/${p.id}`} className="flex items-center gap-3 font-medium text-ink hover:text-brand">
                          <span className="avatar">{initials(p.name)}</span>
                          {p.name}
                        </Link>
                      </td>
                      <td>
                        <span className={`badge ${labels.get(p.stage)?.badge ?? colorBadge("slate")}`}>{labels.get(p.stage)?.label ?? p.stage}</span>
                      </td>
                      <td className="text-muted">{formatPhone(p.phone)}</td>
                      <td className="text-faint">{p.clinicName}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div>
          <PatientForm clinics={clinicOpts} fixedClinic={Boolean(user.clinicId)} />
        </div>
      </div>
    </div>
  );
}
