import { asc, eq } from "drizzle-orm";
import Link from "next/link";
import { db } from "@/db";
import { clinics, whatsappChannels } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { listTeams, companyMembers, teamUsage } from "@/lib/teams";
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

  const [teams, pool, clinicList, usage, channelRows] = await Promise.all([
    listTeams(user),
    companyMembers(user.companyId),
    db
      .select({ id: clinics.id, name: clinics.name })
      .from(clinics)
      .where(eq(clinics.companyId, user.companyId))
      .orderBy(asc(clinics.name)),
    teamUsage(user),
    db
      .select({ label: whatsappChannels.label, businessTeamId: whatsappChannels.businessTeamId, afterTeamId: whatsappChannels.afterTeamId })
      .from(whatsappChannels)
      .where(eq(whatsappChannels.companyId, user.companyId)),
  ]);

  // Equipes que atendem um número de WhatsApp por horário (§4.5). O gestor
  // precisa ver aqui que uma equipe é "carga de roteamento" antes de esvaziá-la:
  // um número apontado para uma equipe sem integrantes cai, em silêncio, na fila
  // geral da empresa (ver resolveInboundAssignment).
  const routingByTeam = new Map<string, { label: string; when: "business" | "after" }[]>();
  const pushRoute = (teamId: string | null, label: string, when: "business" | "after") => {
    if (!teamId) return;
    const arr = routingByTeam.get(teamId) ?? [];
    arr.push({ label, when });
    routingByTeam.set(teamId, arr);
  };
  for (const c of channelRows) {
    pushRoute(c.businessTeamId, c.label, "business");
    pushRoute(c.afterTeamId, c.label, "after");
  }
  const whenLabel = (w: "business" | "after") => (w === "business" ? "horário comercial" : "fora do horário");

  return (
    <div className="stagger">
      <PageHeader
        backHref="/configuracoes"
        backLabel="Administração"
        title="Equipes e setores"
        subtitle="Agrupe pessoas por setor para organizar o atendimento e a distribuição."
      >
        <TeamForm clinics={clinicList} pool={pool} />
      </PageHeader>

      {teams.length === 0 ? (
        <div className="card card-pad flex flex-col items-center gap-3 py-12 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl" style={{ backgroundColor: "#0891b21a", color: "#0891b2" }}>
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
        <div className="stagger-cards grid gap-4">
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
                  usage={usage.get(t.id) ?? { numbers: 0, conversations: 0 }}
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

              {routingByTeam.has(t.id) ? (
                <div
                  className={`mt-3 rounded-lg px-3 py-2 text-xs ${t.members.length === 0 ? "border border-warn/30 bg-warn-50 text-warn" : "bg-surface-2 text-muted"}`}
                  data-team-routing={t.id}
                  data-routing-orphan={t.members.length === 0 ? "yes" : "no"}
                >
                  {t.members.length === 0 ? (
                    <>
                      Esta equipe atende {routingByTeam.get(t.id)!.map((r) => `${r.label} (${whenLabel(r.when)})`).join(", ")}, mas não tem integrantes. As conversas caem na fila geral da empresa até você adicionar alguém. Ajuste o número em{" "}
                      <Link href="/configuracoes/whatsapp" className="link-inherit">Canais de WhatsApp</Link>.
                    </>
                  ) : (
                    <>Recebe conversas de: {routingByTeam.get(t.id)!.map((r) => `${r.label} (${whenLabel(r.when)})`).join(", ")}.</>
                  )}
                </div>
              ) : null}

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
