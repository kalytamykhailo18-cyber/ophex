import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { requireUser, requireCap } from "@/lib/guard";
import { getRoleDefault, resolveDashboard } from "@/lib/dashboard-server";
import { availableTiles, resolveTileOrder } from "@/lib/dashboard";
import { defaultCapabilitiesFor } from "@/lib/rbac";
import { resetUserLayout } from "@/lib/actions/dashboard";
import DashboardBuilder from "@/components/dashboard/DashboardBuilder";
import type { Role } from "@/db/schema";

export const metadata = { title: "Personalizar painel" };

const ROLE_LABELS: Record<string, string> = { owner: "Dono", admin: "Administrador", manager: "Gerente", doctor: "Médico", secretary: "Secretária" };
const EDITABLE_ROLES = ["admin", "manager", "doctor", "secretary"];

type SP = { role?: string; saved?: string; reset?: string; savedrole?: string; err?: string };

export default async function PersonalizarPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "dashboard.view");
  const sp = await searchParams;

  // Painel pessoal de quem está logado.
  const myTiles = availableTiles(user.capabilities, user.role).map((t) => ({ key: t.key, title: t.title, desc: t.desc }));
  const myOrder = await resolveDashboard(user);

  // Admin/dono também editam o padrão de cada papel.
  const isAdmin = user.role === "owner" || user.role === "admin";
  const role = isAdmin && sp.role && EDITABLE_ROLES.includes(sp.role) ? sp.role : "secretary";
  const roleCaps = defaultCapabilitiesFor(role as Role) as unknown as string[];
  const roleTiles = availableTiles(roleCaps, role).map((t) => ({ key: t.key, title: t.title, desc: t.desc }));
  const roleOrder = resolveTileOrder(await getRoleDefault(user, role), null, roleCaps, role);

  return (
    <div className="mx-auto max-w-3xl stagger">
      <PageHeader title="Personalizar painel" subtitle="Escolha quais blocos aparecem no seu painel e em que ordem.">
        <Link href="/dashboard" className="btn btn-sm btn-ghost">Voltar ao painel</Link>
      </PageHeader>

      {sp.saved && <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">Painel salvo.</div>}
      {sp.reset && <div className="anim-field mb-4 rounded-lg border border-line bg-surface-2 p-3 text-sm text-muted">Painel restaurado para o padrão.</div>}
      {sp.savedrole && <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">Padrão do papel salvo.</div>}

      {/* Meu painel */}
      <section className="card card-pad" aria-labelledby="dashpz-meu-h">
        <h2 id="dashpz-meu-h" className="mb-1 text-sm font-semibold">Meu painel</h2>
        <p className="mb-4 text-xs text-muted">Vale só para você. Restaure a qualquer momento para o padrão do seu papel.</p>
        <DashboardBuilder mode="user" initial={myOrder} available={myTiles} />
        <form action={resetUserLayout} className="mt-3 border-t border-line pt-3">
          <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Restaurando...">Restaurar padrão</SubmitButton>
        </form>
      </section>

      {/* Padrão por papel (admin) */}
      {isAdmin && (
        <section className="card card-pad mt-5" aria-labelledby="dashpz-papel-h">
          <h2 id="dashpz-papel-h" className="mb-1 text-sm font-semibold">Padrão por papel</h2>
          <p className="mb-3 text-xs text-muted">Define o painel inicial de cada papel. Só aparecem os blocos que o papel pode acessar.</p>
          <div className="mb-4 flex flex-wrap gap-2 text-xs">
            {EDITABLE_ROLES.map((r) => (
              <Link key={r} href={`/dashboard/personalizar?role=${r}`} aria-current={role === r ? "true" : undefined} data-active={role === r ? "" : undefined} className="chip">
                {ROLE_LABELS[r]}
              </Link>
            ))}
          </div>
          <DashboardBuilder mode="role" role={role} initial={roleOrder} available={roleTiles} />
        </section>
      )}
    </div>
  );
}
