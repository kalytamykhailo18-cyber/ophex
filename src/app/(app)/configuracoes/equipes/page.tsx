import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { listTeams, companyMembers } from "@/lib/teams";
import PageHeader from "@/components/PageHeader";
import TeamForm from "@/components/configuracoes/TeamForm";
import { IconUsers } from "@/components/icons";

export const metadata = { title: "Equipes e setores" };

const roleLabel: Record<string, string> = {
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  doctor: "Médico",
  secretary: "Secretária",
};

export default async function EquipesPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  const [teams, pool, clinicList] = await Promise.all([
    listTeams(user),
    companyMembers(user.companyId),
    db
      .select({ id: clinics.id, name: clinics.name })
      .from(clinics)
      .where(eq(clinics.companyId, user.companyId))
      .orderBy(asc(clinics.name)),
  ]);

  return (
    <div>
      <PageHeader
        title="Equipes e setores"
        subtitle="Agrupe pessoas por setor para organizar o atendimento e a distribuição."
      >
        <Link href="/configuracoes" className="btn btn-outline">
          Voltar
        </Link>
        <TeamForm clinics={clinicList} pool={pool} />
      </PageHeader>

      {teams.length === 0 ? (
        <div className="card card-pad flex flex-col items-center gap-3 py-12 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand">
            <IconUsers className="h-6 w-6" />
          </span>
          <div>
            <h2 className="text-sm font-semibold text-ink">Nenhuma equipe ainda</h2>
            <p className="mt-1 text-sm text-muted">
              Crie uma equipe (ex.: Recepção, Comercial) para agrupar pessoas e distribuir o atendimento.
            </p>
          </div>
          <TeamForm clinics={clinicList} pool={pool} />
        </div>
      ) : (
        <div className="grid gap-4">
          {teams.map((t) => (
            <div key={t.id} className="card card-pad">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-ink">{t.name}</h2>
                    <span className="badge badge-muted">
                      {t.clinicName ?? "Toda a empresa"}
                    </span>
                    {t.forDistribution ? (
                      <span className="badge badge-info">Distribuição</span>
                    ) : null}
                  </div>
                  {t.description ? (
                    <p className="mt-1 text-sm text-muted">{t.description}</p>
                  ) : null}
                </div>
                <TeamForm
                  clinics={clinicList}
                  pool={pool}
                  team={{
                    id: t.id,
                    name: t.name,
                    description: t.description,
                    clinicId: t.clinicId,
                    forDistribution: t.forDistribution,
                    memberIds: t.members.map((m) => m.id),
                  }}
                />
              </div>

              <div className="mt-3 border-t border-line pt-3">
                {t.members.length === 0 ? (
                  <p className="text-[13px] text-faint">Sem integrantes. Edite a equipe para adicionar pessoas.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {t.members.map((m) => (
                      <span
                        key={m.id}
                        className="inline-flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-[12px] text-ink"
                      >
                        {m.name}
                        <span className="text-faint">{roleLabel[m.role] ?? m.role}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
