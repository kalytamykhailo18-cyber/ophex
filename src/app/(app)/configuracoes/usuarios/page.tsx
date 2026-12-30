import Link from "next/link";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { users, roles, clinics } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { grantableCapabilities, sanitizeCapabilities } from "@/lib/rbac";
import { seatCheck } from "@/lib/entitlements";
import PageHeader from "@/components/PageHeader";
import UserForm from "@/components/configuracoes/UserForm";

export const metadata = { title: "Equipe" };

const roleLabel: Record<string, string> = {
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  doctor: "Médico",
  secretary: "Secretária",
};

export default async function UsuariosPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  const members = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      active: users.active,
      customRoleId: users.customRoleId,
      customRoleName: roles.name,
      clinicId: users.clinicId,
      clinicName: clinics.name,
    })
    .from(users)
    .leftJoin(roles, eq(users.customRoleId, roles.id))
    .leftJoin(clinics, eq(users.clinicId, clinics.id))
    .where(eq(users.companyId, user.companyId))
    .orderBy(asc(users.name));

  const clinicList = await db
    .select({ id: clinics.id, name: clinics.name })
    .from(clinics)
    .where(eq(clinics.companyId, user.companyId))
    .orderBy(asc(clinics.name));

  // `assignable` marca os papéis cujas permissões o ator pode conceder (teto de
  // privilégio, INC608/609): o UserForm só oferece esses no seletor (mais o papel
  // que o membro já tem), em vez de listar um papel que daria erro no submit.
  const grantable = new Set(grantableCapabilities(user));
  const customRoleRows = await db
    .select({ id: roles.id, name: roles.name, capabilities: roles.capabilities })
    .from(roles)
    .where(eq(roles.companyId, user.companyId))
    .orderBy(asc(roles.name));
  const customRoleList = customRoleRows.map((r) => ({
    id: r.id,
    name: r.name,
    assignable: sanitizeCapabilities(r.capabilities).every((c) => grantable.has(c)),
  }));

  const canAssignOwner = user.role === "owner";
  const seat = await seatCheck(user.companyId);
  // Admin tem settings.view (vê esta tela) mas NÃO billing.manage por padrão (rbac.ts),
  // e a tela de Assinatura exige billing.manage. Sem este gate, o "faça upgrade" levava
  // o admin a uma página sem permissão (regra no-orphan: a visibilidade da entrada casa
  // com a cap do destino). A quem não pode trocar o plano, mostramos texto claro.
  const canUpgrade = hasCap(user.capabilities, "billing.manage");

  return (
    <div className="stagger">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Equipe" subtitle="Quem tem acesso e o que cada pessoa pode fazer.">
      </PageHeader>

      <div
        className={`mb-4 rounded-lg px-4 py-2.5 text-sm ${seat.ok ? "bg-surface-2 text-muted" : "bg-warn-50 text-warn"}`}
        data-seat-usage
        data-seat-ok={seat.ok ? "yes" : "no"}
      >
        {seat.used} de {seat.limit} usuário(s) ativo(s) no seu plano.{" "}
        {seat.ok ? (
          <span>Você pode adicionar mais {seat.limit - seat.used}.</span>
        ) : (
          canUpgrade ? (
            <span>
              Limite atingido. Desative alguém ou{" "}
              <Link href="/configuracoes/assinatura" className="link font-semibold">faça upgrade</Link> para adicionar mais.
            </span>
          ) : (
            <span>
              Limite atingido. Desative alguém, ou peça a quem cuida da assinatura da clínica um plano maior para adicionar mais.
            </span>
          )
        )}
      </div>

      <div className="mb-4">
        <UserForm clinics={clinicList} customRoles={customRoleList} canAssignOwner={canAssignOwner} />
      </div>

      <div className="stagger-cards grid gap-3">
        {members.map((m) => (
          <div key={m.id} className="card card-pad">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="truncate text-sm font-semibold text-ink">{m.name}</h3>
                  {!m.active ? (
                    <span className="badge badge-muted">Inativo</span>
                  ) : null}
                </div>
                <p className="truncate text-xs text-muted">{m.email}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                  <span className="rounded-md bg-brand-50 px-2 py-0.5 font-medium text-brand">
                    {roleLabel[m.role] ?? m.role}
                  </span>
                  {m.customRoleName ? (
                    <span className="rounded-md bg-surface-2 px-2 py-0.5 text-muted">
                      Papel: {m.customRoleName}
                    </span>
                  ) : null}
                  <span className="text-faint">{m.clinicName ?? "Todas as clínicas"}</span>
                </div>
              </div>
              <UserForm
                clinics={clinicList}
                customRoles={customRoleList}
                canAssignOwner={canAssignOwner}
                member={{
                  id: m.id,
                  name: m.name,
                  email: m.email,
                  role: m.role,
                  customRoleId: m.customRoleId,
                  clinicId: m.clinicId,
                  active: m.active,
                }}
                isSelf={m.id === user.id}
              />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
