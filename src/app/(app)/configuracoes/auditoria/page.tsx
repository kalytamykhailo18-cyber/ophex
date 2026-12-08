import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import PageHeader from "@/components/PageHeader";

export const metadata = { title: "Auditoria" };

const actionLabel: Record<string, string> = {
  "role.create": "Papel criado",
  "role.update": "Papel alterado",
  "role.delete": "Papel excluído",
  "user.create": "Membro adicionado",
  "user.update": "Acesso alterado",
  "access.denied": "Acesso negado",
  "auth.login": "Entrada",
  "auth.logout": "Saída",
  "auth.login_failed": "Falha no login",
  "auth.password_change": "Senha alterada",
  "auth.password_reset": "Senha redefinida",
  "auth.sessions_revoked": "Sessões encerradas",
};

// Eventos de segurança destacados em vermelho.
const DANGER_ACTIONS = new Set(["access.denied", "auth.login_failed"]);

function fmt(d: Date): string {
  return d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
}

export default async function AuditoriaPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  const events = await db
    .select({
      id: auditLogs.id,
      actorName: auditLogs.actorName,
      action: auditLogs.action,
      detail: auditLogs.detail,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(eq(auditLogs.companyId, user.companyId))
    .orderBy(desc(auditLogs.createdAt))
    .limit(100);

  return (
    <div>
      <PageHeader
        title="Auditoria"
        subtitle="Registro de mudanças de acesso e tentativas negadas (100 eventos mais recentes)."
      >
        <Link href="/configuracoes" className="btn btn-outline">
          Voltar
        </Link>
      </PageHeader>

      {events.length === 0 ? (
        <p className="card card-pad text-sm text-muted">Nenhum evento registrado ainda.</p>
      ) : (
        <div className="card overflow-hidden">
          <ul className="divide-y divide-line">
            {events.map((e) => {
              const denied = DANGER_ACTIONS.has(e.action);
              return (
                <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                          denied ? "bg-danger-50 text-danger" : "bg-brand-50 text-brand"
                        }`}
                      >
                        {actionLabel[e.action] ?? e.action}
                      </span>
                      <span className="text-sm font-medium text-ink">{e.actorName}</span>
                    </div>
                    <p className="mt-1 text-sm text-muted">{e.detail}</p>
                  </div>
                  <time className="shrink-0 text-[11px] text-faint" dateTime={e.createdAt.toISOString()}>
                    {fmt(e.createdAt)}
                  </time>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
