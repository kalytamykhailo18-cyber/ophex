import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { STAGE_ORDER, stageLabel, stageBar, type Stage } from "@/lib/stages";
import { setPatientStage } from "@/lib/actions/patients";
import PageHeader from "@/components/PageHeader";
import { IconChevron } from "@/components/icons";

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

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
    <div>
      <PageHeader title="Funil de pacientes" subtitle="Acompanhe cada paciente da captação ao retorno." />

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {STAGE_ORDER.map((stage, i) => {
          const items = byStage(stage);
          const prev = STAGE_ORDER[i - 1];
          const next = STAGE_ORDER[i + 1];
          return (
            <div key={stage} className="flex flex-col rounded-2xl border border-line bg-surface-2 p-2.5">
              <div className="mb-2.5 flex items-center justify-between px-1.5 pt-1">
                <span className="flex items-center gap-2 text-[12px] font-semibold text-ink">
                  <span className={`h-2 w-2 rounded-full ${stageBar[stage]}`} />
                  {stageLabel[stage]}
                </span>
                <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-bold text-muted shadow-[var(--shadow-card)]">
                  {items.length}
                </span>
              </div>

              <div className="space-y-2">
                {items.map((p) => (
                  <div key={p.id} className="group rounded-xl border border-line bg-surface p-3 shadow-[var(--shadow-card)] transition-all hover:border-line-strong hover:shadow-[var(--shadow-lift)]">
                    <Link href={`/pacientes/${p.id}`} className="flex items-center gap-2.5">
                      <span className="avatar h-8 w-8 text-[11px]">{initials(p.name)}</span>
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink group-hover:text-brand">{p.name}</span>
                    </Link>
                    <div className="mt-1.5 truncate pl-[42px] text-[11px] text-faint">
                      {p.source ? p.source : p.clinicName}
                    </div>
                    <div className="mt-2.5 flex items-center justify-between border-t border-line pt-2">
                      {prev ? (
                        <MoveButton id={p.id} stage={prev} dir="prev" title={`Mover para ${stageLabel[prev]}`} />
                      ) : <span className="h-7 w-7" />}
                      {next ? (
                        <MoveButton id={p.id} stage={next} dir="next" title={`Mover para ${stageLabel[next]}`} />
                      ) : <span className="h-7 w-7" />}
                    </div>
                  </div>
                ))}
                {items.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-line-strong py-6 text-center text-[11px] text-faint">
                    Vazio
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

function MoveButton({ id, stage, dir, title }: { id: string; stage: Stage; dir: "prev" | "next"; title: string }) {
  return (
    <form action={setPatientStage}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="stage" value={stage} />
      <button
        type="submit"
        title={title}
        className="flex h-7 w-7 items-center justify-center rounded-lg border border-line text-faint hover:border-brand-100 hover:bg-brand-50 hover:text-brand"
      >
        <IconChevron className={`h-4 w-4 ${dir === "prev" ? "rotate-180" : ""}`} />
      </button>
    </form>
  );
}
