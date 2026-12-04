import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { STAGE_ORDER, stageLabel, type Stage } from "@/lib/stages";
import { setPatientStage } from "@/lib/actions/patients";

export default async function FunilPage() {
  const user = await requireUser();

  const list = await db
    .select({
      id: patients.id,
      name: patients.name,
      phone: patients.phone,
      stage: patients.stage,
      source: patients.source,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(tenantFilter(user, patients.companyId, patients.clinicId))
    .orderBy(asc(patients.name));

  const byStage = (s: Stage) => list.filter((p) => p.stage === s);

  return (
    <div className="mx-auto max-w-6xl">
      <h1 className="text-xl font-semibold text-slate-900">Funil de pacientes</h1>
      <p className="mt-1 text-sm text-slate-500">
        Acompanhe cada paciente da captação ao retorno.
      </p>

      <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {STAGE_ORDER.map((stage, i) => {
          const items = byStage(stage);
          const prev = STAGE_ORDER[i - 1];
          const next = STAGE_ORDER[i + 1];
          return (
            <div key={stage} className="rounded-xl bg-slate-100/70 p-3">
              <div className="mb-3 flex items-center justify-between px-1">
                <span className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  {stageLabel[stage]}
                </span>
                <span className="rounded-full bg-white px-2 py-0.5 text-xs font-medium text-slate-500">
                  {items.length}
                </span>
              </div>

              <div className="space-y-2">
                {items.map((p) => (
                  <div key={p.id} className="rounded-lg border border-slate-200 bg-white p-3">
                    <Link
                      href={`/pacientes/${p.id}`}
                      className="text-sm font-medium text-slate-800 hover:underline"
                    >
                      {p.name}
                    </Link>
                    <div className="mt-0.5 text-xs text-slate-400">
                      {p.source ? p.source : p.clinicName}
                    </div>
                    <div className="mt-2 flex justify-between">
                      {prev ? (
                        <MoveButton id={p.id} stage={prev} label="‹" title={`Mover para ${stageLabel[prev]}`} />
                      ) : (
                        <span />
                      )}
                      {next ? (
                        <MoveButton id={p.id} stage={next} label="›" title={`Mover para ${stageLabel[next]}`} />
                      ) : (
                        <span />
                      )}
                    </div>
                  </div>
                ))}
                {items.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-slate-300 p-3 text-center text-xs text-slate-400">
                    vazio
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MoveButton({
  id,
  stage,
  label,
  title,
}: {
  id: string;
  stage: Stage;
  label: string;
  title: string;
}) {
  return (
    <form action={setPatientStage}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="stage" value={stage} />
      <button
        type="submit"
        title={title}
        className="h-6 w-6 rounded border border-slate-300 text-sm font-bold text-slate-500 hover:bg-slate-100"
      >
        {label}
      </button>
    </form>
  );
}
