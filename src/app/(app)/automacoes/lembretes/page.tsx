import Link from "next/link";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { reminderRules, services as servicesTable } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { ensureDefaultReminders } from "@/lib/reminders-server";
import {
  REMINDER_TYPES,
  typeByKey,
  CHANNELS,
  channelLabel,
  offsetsLabel,
  offsetsToInput,
  renderTemplate,
  PLACEHOLDERS,
} from "@/lib/reminders";
import {
  toggleReminderType,
  saveReminderRule,
  addReminderOverride,
  deleteReminderOverride,
} from "@/lib/actions/reminders";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconClock } from "@/components/icons";
import type { ReminderType } from "@/db/schema";

export const metadata = { title: "Lembretes" };

type Rule = typeof reminderRules.$inferSelect;
type Svc = { id: string; name: string };

export default async function LembretesPage() {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  await ensureDefaultReminders(user);

  const rules = await db
    .select()
    .from(reminderRules)
    .where(eq(reminderRules.companyId, user.companyId))
    .orderBy(asc(reminderRules.type));
  const services: Svc[] = await db
    .select({ id: servicesTable.id, name: servicesTable.name })
    .from(servicesTable)
    .where(and(eq(servicesTable.companyId, user.companyId), eq(servicesTable.active, true)))
    .orderBy(asc(servicesTable.name));
  const svcName = (id: string) => services.find((s) => s.id === id)?.name ?? id;

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Lembretes" subtitle="Os lembretes de consulta, retorno e aniversário, como presets simples. Eles respeitam o horário de silêncio e as regras de canal.">
        <Link href="/automacoes" className="btn btn-outline">Voltar</Link>
      </PageHeader>

      <div className="mb-5 rounded-lg border border-line bg-surface-2 p-3 text-xs text-muted">
        Como funciona: uma consulta cancelada ou remarcada cancela ou move os lembretes pendentes automaticamente. O
        paciente confirma ou cancela com um toque, e isso atualiza a agenda. Envios fora do horário de silêncio são
        segurados até liberar, nunca descartados.
      </div>

      <div className="stagger-cards space-y-5">
        {REMINDER_TYPES.map((t) => {
          const def = rules.find((r) => r.type === t.key && r.isDefault);
          const overrides = rules.filter((r) => r.type === t.key && !r.isDefault);
          if (!def) return null;
          // Serviços que já têm ajuste próprio: fora do select de "adicionar", senão
          // dá para criar um segundo ajuste de serviço único para o mesmo serviço
          // (dois cartões, precedência ambígua). Um ajuste por serviço, por tipo.
          const coveredIds = new Set(overrides.flatMap((o) => o.serviceScope));
          const availableServices = services.filter((s) => !coveredIds.has(s.id));
          return (
            <div key={t.key} className="card p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-medium">{t.label}</h2>
                  <p className="mt-1 text-xs text-faint">{t.hint}</p>
                </div>
                <form action={toggleReminderType}>
                  <input type="hidden" name="id" value={def.id} />
                  <SubmitButton
                    className={`btn btn-sm ${def.enabled ? "btn-outline" : "btn-primary"}`}
                    pendingLabel={def.enabled ? "Desativando..." : "Ativando..."}
                  >
                    {def.enabled ? "Desativar" : "Ativar"}
                  </SubmitButton>
                </form>
              </div>
              <span className={`mt-2 inline-block rounded-full px-2 py-0.5 text-xs ${def.enabled ? "bg-success-50 text-success" : "bg-surface-2 text-muted"}`}>
                {def.enabled ? "Ativo" : "Desativado"} · {offsetsLabel(def.offsetsHours)} · {channelLabel[def.channel]}
              </span>

              {def.enabled && (
                <>
                  <RuleEditor rule={def} />
                  <Preview rule={def} />

                  {/* Overrides por serviço */}
                  <div className="mt-5 border-t border-line pt-4">
                    <h3 className="text-sm font-medium">Ajustes por serviço</h3>
                    <p className="mt-1 text-xs text-faint">Opcional: um horário/modelo diferente para serviços específicos. Sem ajuste, vale para todos.</p>
                    {overrides.length > 0 && (
                      <ul className="mt-3 space-y-3">
                        {overrides.map((o) => (
                          <li key={o.id} className="rounded-lg border border-line p-3">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-medium">{o.serviceScope.map(svcName).join(", ") || "sem serviço"}</span>
                              <ConfirmSubmitButton
                                action={deleteReminderOverride}
                                fields={{ id: o.id }}
                                triggerLabel="remover ajuste"
                                triggerClassName="btn btn-xs btn-danger-ghost"
                                triggerProps={{ "data-remove-override": o.id }}
                                title="Remover este ajuste por serviço?"
                                description="O horário e o modelo personalizados deste ajuste serão descartados. O serviço volta a seguir a regra geral do lembrete."
                                confirmLabel="Remover ajuste"
                                successMessage="Ajuste por serviço removido."
                              />
                            </div>
                            <p className="mt-1 text-xs text-faint">{offsetsLabel(o.offsetsHours)} · {channelLabel[o.channel]}</p>
                            <RuleEditor rule={o} />
                          </li>
                        ))}
                      </ul>
                    )}
                    {availableServices.length > 0 ? (
                      <form action={addReminderOverride} className="mt-3 flex flex-wrap items-center gap-2">
                        <input type="hidden" name="type" value={t.key} />
                        <select name="service" className="input input-sm w-56" aria-label="Serviço do ajuste">
                          {availableServices.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </select>
                        <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Adicionando...">Adicionar ajuste por serviço</SubmitButton>
                      </form>
                    ) : services.length > 0 ? (
                      <p className="mt-3 text-xs text-faint">Todos os serviços ativos já têm ajuste próprio para este lembrete.</p>
                    ) : null}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function RuleEditor({ rule }: { rule: Rule }) {
  const t = typeByKey[rule.type as ReminderType];
  return (
    <form action={saveReminderRule} className="mt-4 space-y-3">
      <input type="hidden" name="id" value={rule.id} />
      <div className="flex flex-wrap items-end gap-3">
        {rule.type !== "birthday" && (
          <label className="text-sm">
            <span className="mb-1 block text-muted">{rule.type === "return" ? "Dias antes" : "Horas antes"} {t.allowsMultiple ? "(separe por vírgula)" : ""}</span>
            <input name="offsets" defaultValue={offsetsToInput(rule.type as ReminderType, rule.offsetsHours)} placeholder={rule.type === "return" ? "30" : "24, 2"} className="input input-sm w-40" />
          </label>
        )}
        <label className="text-sm">
          <span className="mb-1 block text-muted">Canal</span>
          <select name="channel" defaultValue={rule.channel} className="input input-sm w-36">
            {CHANNELS.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
          </select>
        </label>
        {rule.type === "appointment" && (
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="oneTapConfirm" defaultChecked={rule.oneTapConfirm} /> Confirmar/cancelar com um toque
          </label>
        )}
        {rule.type === "appointment" && (
          <label className="flex items-center gap-2 text-sm" title="Envia um aviso interno ao profissional da consulta, no mesmo horário do lembrete.">
            <input type="checkbox" name="notifyStaff" defaultChecked={rule.notifyStaff} /> Avisar também o profissional
          </label>
        )}
      </div>
      {rule.type === "appointment" && (
        <p className="text-xs text-faint">O aviso ao profissional chega pela central de notificações (não consome WhatsApp) e respeita a preferência de cada profissional em Conta &gt; Notificações.</p>
      )}
      <label className="block text-sm">
        <span className="mb-1 block text-muted">Mensagem</span>
        <textarea name="template" rows={2} defaultValue={rule.template} className="input w-full text-sm" />
      </label>
      <p className="text-xs text-faint">Campos disponíveis: {PLACEHOLDERS.map((p) => `{${p.token}}`).join(" ")}</p>
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar</SubmitButton>
    </form>
  );
}

function Preview({ rule }: { rule: Rule }) {
  return (
    <div className="mt-3 rounded-lg bg-brand-50/60 p-3">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted"><IconClock className="h-3.5 w-3.5" /> Pré-visualização</p>
      <p className="mt-1 text-sm">{renderTemplate(rule.template)}</p>
    </div>
  );
}
