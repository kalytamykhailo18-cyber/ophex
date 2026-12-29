import Link from "next/link";
import { requireOperator } from "@/lib/platform/auth";
import { listTenants, type TenantHealth } from "@/lib/platform/tenants";
import { PLANS, subStatusLabel, subStatusBadge } from "@/lib/billing";
import { IconUsers } from "@/components/icons";

export const metadata = { title: "Inquilinos — Ophex" };

const HEALTH_LABEL: Record<TenantHealth, string> = {
  suspended: "Suspenso",
  past_due: "Pagamento atrasado",
  trial_ending: "Teste acabando",
  no_users: "Sem usuários",
};

function fmtDate(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
}

export default async function TenantsPage() {
  await requireOperator();
  const tenants = await listTenants();

  const active = tenants.filter((t) => t.status === "active").length;
  const trialing = tenants.filter((t) => t.status === "trialing").length;
  const attention = tenants.filter((t) => t.health.length > 0).length;

  return (
    <div className="stagger">
      <div className="mb-5">
        <h1 className="text-lg font-semibold text-ink">Inquilinos</h1>
        <p className="text-sm text-muted">As clínicas que usam o Ophex. {tenants.length} no total, {active} ativas, {trialing} em teste, {attention} pedindo atenção.</p>
      </div>

      {tenants.length === 0 ? (
        <div className="empty" data-no-tenants>
          <IconUsers className="mx-auto h-8 w-8 text-faint" />
          <p className="mt-2 text-sm font-medium text-ink">Nenhuma clínica ainda</p>
          <p className="text-xs text-faint">As clínicas aparecem aqui assim que a primeira conta é criada na plataforma.</p>
        </div>
      ) : (
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full min-w-[720px] text-sm">
          <thead>
            <tr className="bg-surface-2 text-left text-xs text-muted">
              <th className="p-3 font-medium">Clínica</th>
              <th className="p-3 font-medium">Plano</th>
              <th className="p-3 font-medium">Situação</th>
              <th className="p-3 font-medium">Usuários</th>
              <th className="p-3 font-medium">Pacientes</th>
              <th className="p-3 font-medium">Criada</th>
              <th className="p-3 font-medium">Última atividade</th>
            </tr>
          </thead>
          <tbody className="stagger-cards">
            {tenants.map((t) => (
              <tr key={t.id} data-tenant={t.id} data-plan={t.plan ?? ""} className="border-t border-line hover:bg-surface-2">
                <td className="p-3">
                  <Link href={`/operador/tenants/${t.id}`} className="link font-medium">{t.name}</Link>
                  {t.health.length > 0 && (
                    <div className="mt-1 flex flex-wrap gap-1">
                      {t.health.map((h) => (
                        <span key={h} className={`badge ${h === "trial_ending" || h === "no_users" ? "badge-warn" : "badge-danger"}`} data-health={h}>{HEALTH_LABEL[h]}</span>
                      ))}
                    </div>
                  )}
                </td>
                <td className="p-3 text-muted">{t.plan ? PLANS[t.plan].name : "—"}</td>
                <td className="p-3"><span className={`badge ${subStatusBadge[t.status] ?? "badge-muted"}`} data-status={t.status}>{subStatusLabel[t.status] ?? t.status}</span></td>
                <td className="p-3 text-muted">{t.users}{t.userLimit ? ` / ${t.userLimit}` : ""}</td>
                <td className="p-3 text-muted">{t.patients}</td>
                <td className="p-3 text-faint">{fmtDate(t.createdAt)}</td>
                <td className="p-3 text-faint">{fmtDate(t.lastActiveAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      )}
    </div>
  );
}
