import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { stageLabel, stageColor, type Stage } from "@/lib/stages";
import PatientForm from "@/components/PatientForm";
import PageHeader from "@/components/PageHeader";
import { IconUsers } from "@/components/icons";

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export default async function PacientesPage() {
  const user = await requireUser();

  const [list, clinicOpts] = await Promise.all([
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
      .where(tenantFilter(user, patients.companyId, patients.clinicId))
      .orderBy(asc(patients.name)),
    db
      .select({ id: clinics.id, name: clinics.name })
      .from(clinics)
      .where(eq(clinics.companyId, user.companyId))
      .orderBy(asc(clinics.name)),
  ]);

  return (
    <div>
      <PageHeader title="Pacientes" subtitle={`${list.length} ${list.length === 1 ? "paciente cadastrado" : "pacientes cadastrados"}`} />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {list.length === 0 ? (
            <div className="empty">
              <IconUsers className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhum paciente ainda</p>
              <p className="mt-1 text-xs text-muted">Cadastre o primeiro paciente no formulário ao lado.</p>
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
                        <span className={`badge ${stageColor[p.stage as Stage]}`}>{stageLabel[p.stage as Stage]}</span>
                      </td>
                      <td className="text-muted">{p.phone ?? "—"}</td>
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
