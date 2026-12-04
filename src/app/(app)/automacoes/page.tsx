import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { automations } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { triggerLabel } from "@/lib/format";
import { toggleAutomation } from "@/lib/actions/automations";
import AutomationForm from "@/components/AutomationForm";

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
    <div className="mx-auto max-w-5xl">
      <h1 className="text-xl font-semibold text-slate-900">Automações</h1>
      <p className="mt-1 text-sm text-slate-500">
        Lembretes e follow-up automáticos por WhatsApp.
      </p>

      <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-3">
          {list.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white p-8 text-center text-sm text-slate-500">
              Nenhuma automação configurada.
            </div>
          ) : (
            list.map((a) => (
              <div key={a.id} className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-slate-800">{a.name}</span>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-600">
                        {triggerLabel[a.trigger]}
                      </span>
                    </div>
                    {a.delayHours != null ? (
                      <div className="mt-1 text-xs text-slate-400">Dispara após {a.delayHours}h</div>
                    ) : null}
                    {a.message ? (
                      <p className="mt-2 text-sm text-slate-600">&ldquo;{a.message}&rdquo;</p>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className={`text-xs font-medium ${a.active ? "text-green-700" : "text-slate-400"}`}>
                      {a.active ? "Ativa" : "Pausada"}
                    </span>
                    {canManage ? (
                      <form action={toggleAutomation}>
                        <input type="hidden" name="id" value={a.id} />
                        <button
                          className={`h-6 w-11 rounded-full p-0.5 transition ${a.active ? "bg-green-500" : "bg-slate-300"}`}
                          title={a.active ? "Pausar" : "Ativar"}
                        >
                          <span
                            className={`block h-5 w-5 rounded-full bg-white transition ${a.active ? "translate-x-5" : "translate-x-0"}`}
                          />
                        </button>
                      </form>
                    ) : null}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <div>
          {canManage ? (
            <AutomationForm />
          ) : (
            <p className="text-sm text-slate-500">Somente dono e administrador gerenciam automações.</p>
          )}
          <p className="mt-3 text-xs text-slate-400">
            As automações rodam em fila em segundo plano e enviam pelo WhatsApp oficial quando
            a integração estiver conectada.
          </p>
        </div>
      </div>
    </div>
  );
}
