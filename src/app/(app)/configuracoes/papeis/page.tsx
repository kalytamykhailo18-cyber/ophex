import { asc, count, eq } from "drizzle-orm";
import { db } from "@/db";
import { roles, users } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { defaultCapabilitiesFor, grantableCapabilities, CAPABILITY_LABELS, type Capability } from "@/lib/rbac";
import PageHeader from "@/components/PageHeader";
import RoleCard from "@/components/configuracoes/RoleCard";

export const metadata = { title: "Papéis e permissões" };

const BUILTIN: { role: Parameters<typeof defaultCapabilitiesFor>[0]; label: string; desc: string }[] = [
  { role: "owner", label: "Dono", desc: "Dono da conta. Acesso total e nunca pode ser restringido." },
  { role: "admin", label: "Administrador", desc: "Acesso total, inclusive administração." },
  { role: "manager", label: "Gerente", desc: "Opera todos os módulos, sem administração." },
  { role: "doctor", label: "Médico", desc: "Agenda e prontuário; assina os atendimentos." },
  { role: "secretary", label: "Secretária", desc: "Recepção: agenda, pacientes, funil, mensagens e financeiro." },
];

export default async function PapeisPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  const custom = await db
    .select({ id: roles.id, name: roles.name, capabilities: roles.capabilities })
    .from(roles)
    .where(eq(roles.companyId, user.companyId))
    .orderBy(asc(roles.name));

  // Quantos membros usam cada papel personalizado.
  const counts = await db
    .select({ customRoleId: users.customRoleId, n: count() })
    .from(users)
    .where(eq(users.companyId, user.companyId))
    .groupBy(users.customRoleId);
  const countBy = new Map(counts.map((c) => [c.customRoleId, Number(c.n)]));

  // Teto de concessão: o editor só oferece permissões que este ator pode conceder
  // (as próprias). Espelha a guarda de servidor em createRole/updateRole.
  const grantable = grantableCapabilities(user) as string[];

  return (
    <div className="stagger">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Papéis e permissões" subtitle="Defina exatamente o que cada pessoa pode acessar.">
      </PageHeader>

      <section className="space-y-3" aria-labelledby="papeis-custom-h">
        <div className="flex items-center justify-between">
          <h2 id="papeis-custom-h" className="text-sm font-semibold text-ink">Papéis personalizados</h2>
          <RoleCard grantable={grantable} />
        </div>
        {custom.length === 0 ? (
          <p className="card card-pad text-sm text-muted">
            Nenhum papel personalizado ainda. Crie um para conceder um conjunto específico de permissões,
            sem depender dos cargos padrão.
          </p>
        ) : (
          <div className="stagger-cards grid gap-3">
            {custom.map((r) => (
              <RoleCard
                key={r.id}
                grantable={grantable}
                role={{
                  id: r.id,
                  name: r.name,
                  capabilities: r.capabilities,
                  memberCount: countBy.get(r.id) ?? 0,
                }}
              />
            ))}
          </div>
        )}
      </section>

      <section className="mt-8 space-y-3" aria-labelledby="papeis-padrao-h">
        <h2 id="papeis-padrao-h" className="text-sm font-semibold text-ink">Cargos padrão</h2>
        <p className="text-xs text-faint">
          Cargos internos do sistema, usados quando a pessoa não tem um papel personalizado. Servem de
          referência e não podem ser editados.
        </p>
        <div className="stagger-cards grid gap-3">
          {BUILTIN.map((b) => {
            const caps = defaultCapabilitiesFor(b.role);
            return (
              <div key={b.role} className="card card-pad">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">{b.label}</h3>
                    <p className="mt-0.5 text-xs text-muted">{b.desc}</p>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {caps.map((c) => (
                    <span key={c} className="rounded-md bg-surface-2 px-2 py-0.5 text-[11px] text-muted">
                      {CAPABILITY_LABELS[c as Capability]?.title ?? c}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
