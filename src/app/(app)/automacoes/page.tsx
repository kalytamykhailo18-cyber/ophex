import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { automations } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { triggerLabel } from "@/lib/format";
import { toggleAutomation } from "@/lib/actions/automations";
import AutomationForm from "@/components/AutomationForm";
import PageHeader from "@/components/PageHeader";
import { IconBolt, IconClock } from "@/components/icons";

export default async function AutomacoesPage() {
  const user = await requireUser();
  const canManage = user.role === "owner" || user.role === "admin";

  const list = await db
    .select({
      id: automations.id,
      name: automations.name,
      trigger: automations.trigger,
      delayHours: automations.delayHours,
      message: automations.message,
      active: automations.active,
    })
    .from(automations)
    .where(eq(automations.companyId, user.companyId))
    .orderBy(asc(automations.name));

  return (
    <div>
      <PageHeader title="Automações" subtitle="Lembretes e follow-up automáticos por WhatsApp." />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-3">
          {list.length === 0 ? (
            <div className="empty">
              <IconBolt className="mb-2 h-6 w-6 text-faint" />
              <p className="text-sm font-medium text-ink">Nenhuma automação configurada</p>
              <p className="mt-1 text-xs text-muted">Crie a primeira regra no formulário ao lado.</p>
            </div>
          ) : (
            list.map((a) => (
              <div key={a.id} className="card card-pad">
                <div className="flex items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconBolt className="h-4 w-4" /></span>
                      <span className="font-semibold text-ink">{a.name}</span>
                      <span className="badge badge-info">{triggerLabel[a.trigger]}</span>
                    </div>
                    {a.delayHours != null ? (
                      <div className="mt-2 flex items-center gap-1.5 text-xs text-faint"><IconClock className="h-3.5 w-3.5" /> Dispara após {a.delayHours}h</div>
                    ) : null}
                    {a.message ? <p className="mt-2 border-l-2 border-line pl-3 text-sm italic text-muted">&ldquo;{a.message}&rdquo;</p> : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-2">
                    <span className={`badge ${a.active ? "badge-success" : "badge-muted"}`}><span className="dot" /> {a.active ? "Ativa" : "Pausada"}</span>
                    {canManage ? (
                      <form action={toggleAutomation}>
                        <input type="hidden" name="id" value={a.id} />
                        <button
                          className={`flex h-6 w-11 rounded-full p-0.5 transition-colors ${a.active ? "bg-success" : "bg-line-strong"}`}
                          title={a.active ? "Pausar" : "Ativar"}
                        >
                          <span className={`block h-5 w-5 rounded-full bg-white shadow transition-transform ${a.active ? "translate-x-5" : "translate-x-0"}`} />
                        </button>
                      </form>
                    ) : null}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="space-y-3">
          {canManage ? (
            <AutomationForm />
          ) : (
            <div className="card card-pad text-sm text-muted">Somente dono e administrador gerenciam automações.</div>
          )}
          <p className="rounded-xl border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-xs text-muted">
            As automações rodam em fila em segundo plano e enviam pelo WhatsApp oficial quando a
            integração estiver conectada.
          </p>
        </div>
      </div>
    </div>
  );
}
