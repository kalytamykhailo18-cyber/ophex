import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { stageLabel, stageColor, type Stage } from "@/lib/stages";
import PatientForm from "@/components/PatientForm";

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
    <div className="mx-auto max-w-5xl">
      <h1 className="text-xl font-semibold text-slate-900">Pacientes</h1>
      <p className="mt-1 text-sm text-slate-500">{list.length} cadastrados</p>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {list.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              Nenhum paciente cadastrado ainda.
            </div>
          ) : (
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-left text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 font-medium">Nome</th>
                    <th className="px-4 py-3 font-medium">Etapa</th>
                    <th className="px-4 py-3 font-medium">WhatsApp</th>
                    <th className="px-4 py-3 font-medium">Clínica</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {list.map((p) => (
                    <tr key={p.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-medium text-slate-800">
                        <Link href={`/pacientes/${p.id}`} className="hover:text-slate-900 hover:underline">
                          {p.name}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${stageColor[p.stage as Stage]}`}>
                          {stageLabel[p.stage as Stage]}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-600">{p.phone ?? "-"}</td>
                      <td className="px-4 py-3 text-slate-500">{p.clinicName}</td>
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
