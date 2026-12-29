import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { automations, automationRuns, automationVersions, subscriptions } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { PLANS, type PlanId } from "@/lib/billing";
import {
  statusLabel,
  statusBadge,
  triggerLabel,
  TRIGGER_SENTENCE,
  STEP_KINDS,
  stepSummary,
  conditionsSummary,
  exitSummary,
  runStatusLabel,
  runStatusBadge,
} from "@/lib/automations";
import {
  TRIGGER_CATALOG,
  CONDITION_FIELDS,
  CONDITION_OPS,
  ADDABLE_STEPS,
  EXIT_OPTIONS,
  validateAutomation,
  planAllowsStep,
} from "@/lib/automation-builder";
import {
  updateAutomationTrigger,
  addCondition,
  removeCondition,
  addStep,
  updateStep,
  removeStep,
  moveStep,
  updateTiming,
  updateExits,
  activateAutomation,
  setAutomationStatus,
  archiveAutomation,
  renameAutomation,
  rollbackAutomation,
} from "@/lib/actions/automations";
import AutomationTester from "@/components/ia/AutomationTester";
import ConditionValueFields from "@/components/automacoes/ConditionValueFields";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import PageHeader from "@/components/PageHeader";
import { IconClock } from "@/components/icons";

export const metadata = { title: "Automação" };
const fmtWhen = (d: Date | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");

export default async function AutomacaoBuilderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  const { id } = await params;

  const [a] = await db.select().from(automations).where(and(eq(automations.id, id), eq(automations.companyId, user.companyId))).limit(1);
  if (!a) notFound();

  const [sub] = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, user.companyId)).limit(1);
  const plan: PlanId = (sub?.plan as PlanId) ?? "profissional";

  const runs = await db.select().from(automationRuns).where(eq(automationRuns.automationId, id)).orderBy(desc(automationRuns.createdAt)).limit(8);
  const versions = await db.select().from(automationVersions).where(eq(automationVersions.automationId, id)).orderBy(desc(automationVersions.version)).limit(10);

  const issues = validateAutomation({ actions: a.actions, exitOn: a.exitOn, reEnroll: a.reEnroll }, plan);
  const canActivate = issues.length === 0 && a.status !== "archived";
  const hasMoneyStep = a.actions.some((s) => STEP_KINDS[s.kind]?.risk === "money");

  return (
    <div className="mx-auto max-w-5xl stagger">
      <PageHeader backHref="/automacoes" backLabel="Voltar" title={a.name} subtitle={`${triggerLabel[a.trigger]} · ${a.enrolledCount} contato(s) em andamento`}>
      </PageHeader>

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${statusBadge[a.status]}`}>{statusLabel[a.status]}</span>
        {a.publishedVersion > 0 && <span className="text-xs text-faint">em produção: v{a.publishedVersion}</span>}
        {a.hasUnpublishedChanges && a.status !== "draft" && <span className="badge badge-warn">alterações não ativadas</span>}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="stagger-cards space-y-5 lg:col-span-2">
          {/* Validação */}
          <div className={`card p-4 ${issues.length ? "border-warn/40 bg-warn-50/50" : "border-success/40 bg-success-50/50"}`}>
            <h2 className="text-sm font-medium">{issues.length ? "Ajustes antes de ativar" : "Pronto para ativar"}</h2>
            {issues.length ? (
              <ul className="mt-2 space-y-1 text-sm text-warn">{issues.map((i) => <li key={i.code}>• {i.message}</li>)}</ul>
            ) : (
              <p className="mt-1 text-sm text-success">O fluxo passou nas checagens de plano, saída e laço.</p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <ConfirmSubmitButton
                action={activateAutomation}
                fields={{ id: a.id }}
                triggerLabel={a.publishedVersion > 0 ? "Ativar alterações" : "Ativar"}
                triggerClassName="btn btn-sm btn-primary disabled:opacity-40"
                disabled={!canActivate}
                triggerTitle={canActivate ? undefined : "Resolva os ajustes antes de ativar"}
                title={a.publishedVersion > 0 ? "Ativar as alterações da automação?" : "Ativar esta automação?"}
                description={
                  <>
                    A automação passa a rodar automaticamente a cada novo evento do gatilho ({triggerLabel[a.trigger]}). As ações
                    {hasMoneyStep ? " — incluindo as que gastam dinheiro — " : " "}
                    são executadas de verdade nos contatos{a.enrolledCount > 0 ? ` (${a.enrolledCount} em andamento)` : ""}. Você pode pausar depois.
                  </>
                }
                confirmLabel={a.publishedVersion > 0 ? "Ativar alterações" : "Ativar"}
                successMessage={a.publishedVersion > 0 ? "Alterações ativadas." : "Automação ativada."}
                danger={false}
              />
              {a.status === "active" && (
                <form action={setAutomationStatus}>
                  <input type="hidden" name="id" value={a.id} />
                  <input type="hidden" name="status" value="paused" />
                  <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Pausando...">Pausar</SubmitButton>
                </form>
              )}
            </div>
          </div>

          {/* Gatilho */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Quando (gatilho)</h2>
            <form action={updateAutomationTrigger} className="mt-2 flex flex-wrap items-end gap-2">
              <input type="hidden" name="id" value={a.id} />
              <select name="trigger" defaultValue={a.trigger} className="input input-sm w-72">
                {TRIGGER_CATALOG.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
              <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Salvando...">Salvar gatilho</SubmitButton>
            </form>
            <p className="mt-2 text-xs text-faint">Dispara {TRIGGER_SENTENCE[a.trigger]}.</p>
          </div>

          {/* Condições */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Somente se (condições)</h2>
            {a.conditions.length === 0 ? (
              <p className="mt-1 text-xs text-faint">Sem condições: vale para todos.</p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {a.conditions.map((c, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 text-sm">
                    <span>{c.readout}</span>
                    <form action={removeCondition}>
                      <input type="hidden" name="id" value={a.id} />
                      <input type="hidden" name="index" value={i} />
                      <SubmitButton className="btn btn-xs btn-ghost">remover</SubmitButton>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            <form action={addCondition} className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3">
              <input type="hidden" name="id" value={a.id} />
              <ConditionValueFields fields={CONDITION_FIELDS} ops={CONDITION_OPS} />
              <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Adicionando...">Adicionar condição</SubmitButton>
            </form>
          </div>

          {/* Ações */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Então (ações, em ordem)</h2>
            {a.actions.length === 0 ? (
              <p className="mt-1 text-xs text-faint">Nenhum passo ainda. Adicione abaixo.</p>
            ) : (
              <ol className="mt-2 space-y-2">
                {a.actions.map((s, i) => {
                  const blocked = !planAllowsStep(plan, s);
                  return (
                    <li key={i} className="rounded-lg border border-line p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex items-center gap-2 text-sm font-medium">
                          <span className="flex h-5 w-5 items-center justify-center rounded-full bg-surface-2 text-xs">{i + 1}</span>
                          {STEP_KINDS[s.kind]?.label ?? s.kind}
                          {STEP_KINDS[s.kind]?.risk === "money" && <span className="badge badge-warn">gasta dinheiro</span>}
                          {blocked && <span className="badge badge-danger">acima do plano</span>}
                        </span>
                        <span className="flex items-center gap-1">
                          <form action={moveStep}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="index" value={i} /><input type="hidden" name="dir" value="up" /><SubmitButton className="btn btn-xs btn-ghost" disabled={i === 0} pendingLabel="" aria-label={`Mover o passo ${i + 1} para cima`} title="Mover para cima">↑</SubmitButton></form>
                          <form action={moveStep}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="index" value={i} /><input type="hidden" name="dir" value="down" /><SubmitButton className="btn btn-xs btn-ghost" disabled={i === a.actions.length - 1} pendingLabel="" aria-label={`Mover o passo ${i + 1} para baixo`} title="Mover para baixo">↓</SubmitButton></form>
                          <form action={removeStep}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="index" value={i} /><SubmitButton className="btn btn-xs btn-ghost">remover</SubmitButton></form>
                        </span>
                      </div>
                      <form action={updateStep} className="mt-2 flex flex-wrap items-end gap-2">
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="index" value={i} />
                        {s.kind === "wait" ? (
                          <label className="text-xs">Esperar (horas)
                            <input name="delayHours" type="number" min={1} defaultValue={s.delayHours ?? 24} className="input input-sm ml-2 w-24" />
                          </label>
                        ) : (
                          <span className="w-full sm:w-80">
                            <input name="detail" defaultValue={s.detail ?? ""} placeholder="detalhe do passo" className="input input-sm w-full" />
                            {s.kind === "message" ? (
                              <span className="mt-1 block text-xs text-faint">Use {"{paciente}"}, {"{clinica}"} e {"{agendamento}"} (link de agendamento online, quando ativo).</span>
                            ) : null}
                          </span>
                        )}
                        <SubmitButton className="btn btn-xs btn-ghost" aria-label={`Salvar o passo ${i + 1}`}>salvar</SubmitButton>
                      </form>
                    </li>
                  );
                })}
              </ol>
            )}
            <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
              {ADDABLE_STEPS.map((st) => (
                <form key={st.kind} action={addStep}>
                  <input type="hidden" name="id" value={a.id} />
                  <input type="hidden" name="kind" value={st.kind} />
                  <SubmitButton className="btn btn-xs btn-outline">+ {st.label}</SubmitButton>
                </form>
              ))}
            </div>
          </div>

          {/* Timing + saídas */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Cadência e saída</h2>
            <form action={updateTiming} className="mt-2 flex flex-wrap items-center gap-4">
              <input type="hidden" name="id" value={a.id} />
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="quietHours" defaultChecked={a.quietHours} /> Respeitar horário de silêncio
              </label>
              <label className="text-sm">Máx. 1 msg a cada
                <input name="frequencyCapHours" type="number" min={0} defaultValue={a.frequencyCapHours ?? ""} placeholder="—" className="input input-sm mx-2 w-20" />h por contato
              </label>
              <label className="text-sm">Reinscrição
                <select name="reEnroll" defaultValue={a.reEnroll} className="input input-sm ml-2 w-36">
                  <option value="ignore">ignorar (não duplica)</option>
                  <option value="restart">reiniciar</option>
                  <option value="queue">enfileirar</option>
                </select>
              </label>
              <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Salvando...">Salvar cadência</SubmitButton>
            </form>

            <form action={updateExits} className="mt-4 border-t border-line pt-3">
              <input type="hidden" name="id" value={a.id} />
              <p className="text-sm font-medium">O contato sai do fluxo:</p>
              <div className="mt-2 flex flex-wrap gap-3">
                {EXIT_OPTIONS.map((e) => (
                  <label key={e.key} className="flex items-center gap-1.5 text-sm">
                    <input type="checkbox" name="exit" value={e.key} defaultChecked={a.exitOn.includes(e.key)} /> {e.label}
                  </label>
                ))}
              </div>
              <SubmitButton className="btn btn-sm btn-ghost mt-2" pendingLabel="Salvando...">Salvar saídas</SubmitButton>
              <p className="mt-1 text-xs text-faint">Atual: {exitSummary(a.exitOn)}.</p>
            </form>
          </div>

          {/* Gestão do nome / arquivar */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Nome e arquivo</h2>
            <form action={renameAutomation} className="mt-2 flex flex-wrap items-end gap-2">
              <input type="hidden" name="id" value={a.id} />
              <input name="name" defaultValue={a.name} className="input input-sm w-64" aria-label="Nome" />
              <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Renomeando...">Renomear</SubmitButton>
            </form>
            {a.status !== "archived" && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <ConfirmSubmitButton
                  action={archiveAutomation}
                  fields={{ id: a.id }}
                  triggerLabel="Arquivar"
                  triggerClassName="btn btn-sm btn-ghost"
                  triggerProps={{ "data-archive-automation": a.id }}
                  title="Arquivar esta automação?"
                  description={
                    <>
                      <strong>{a.name}</strong> sai do ar e deixa a lista de automações.
                      {a.status === "active" ? " Ela está ativa e deixa de rodar." : ""}
                      {a.enrolledCount > 0 ? ` ${a.enrolledCount} contato(s) em andamento têm o fluxo interrompido.` : ""}
                      {" "}Para usá-la de novo, será preciso duplicá-la a partir do filtro Arquivadas.
                    </>
                  }
                  confirmLabel="Arquivar"
                  successMessage="Automação arquivada."
                />
                {a.enrolledCount > 0 && <span className="text-xs text-warn">{a.enrolledCount} em andamento sairão do fluxo.</span>}
              </div>
            )}
          </div>

          {/* Histórico de versões */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Histórico de versões</h2>
            {versions.length === 0 ? (
              <p className="mt-1 text-xs text-faint">Nenhuma versão ativada ainda.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">
                {versions.map((v) => {
                  const vIssues = validateAutomation({ actions: v.snapshot.actions, exitOn: v.snapshot.exitOn, reEnroll: v.snapshot.reEnroll }, plan);
                  return (
                  <li key={v.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <span>v{v.version} · {v.note} <span className="text-faint">· {v.publishedByName ?? "—"} · {fmtWhen(v.createdAt)}</span></span>
                    {v.version !== a.publishedVersion && (
                      vIssues.length ? (
                        <span className="shrink-0 text-xs text-warn" title={vIssues.map((i) => i.message).join(" ")}>Não pode reativar: {vIssues[0].message}</span>
                      ) : (
                        <ConfirmSubmitButton
                          action={rollbackAutomation}
                          fields={{ id: a.id, version: String(v.version) }}
                          triggerLabel="Reverter para esta"
                          triggerClassName="btn btn-xs btn-outline"
                          title={`Reverter para a v${v.version}?`}
                          description={<>Isto publica uma nova versão a partir da v{v.version}. A automação passa a rodar com esta configuração nos próximos eventos; a versão atual fica guardada no histórico.</>}
                          confirmLabel="Reverter"
                          successMessage={`Automação revertida para a v${v.version}.`}
                          danger={false}
                        />
                      )
                    )}
                  </li>
                  );
                })}
                {versions.length === 10 ? (
                  <li className="pt-2 text-[11px] text-faint" data-versions-capped>Mostrando as 10 versões mais recentes.</li>
                ) : null}
              </ul>
            )}
          </div>
        </div>

        {/* Lateral: teste + resumo + execuções */}
        <div className="stagger-cards space-y-5">
          <AutomationTester id={a.id} />

          <div className="card p-4">
            <h2 className="text-sm font-medium">Resumo</h2>
            <div className="mt-2 space-y-1 text-xs">
              <p><span className="font-medium">Quando:</span> {triggerLabel[a.trigger]}</p>
              <p><span className="font-medium">Somente se:</span> {conditionsSummary(a.conditions)}</p>
              <p><span className="font-medium">Então:</span> {a.actions.map(stepSummary).join(" · ") || "sem ações"}</p>
              <p><span className="font-medium">Sai:</span> {exitSummary(a.exitOn)}</p>
            </div>
          </div>

          <div className="card p-4">
            <h2 className="flex items-center gap-2 text-sm font-medium"><IconClock className="h-4 w-4 text-muted" /> Execuções recentes</h2>
            {runs.length === 0 ? (
              <p className="mt-2 text-xs text-faint">Ainda não houve execuções.</p>
            ) : (
              <ul className="mt-2 divide-y divide-line">
                {runs.map((r) => (
                  <li key={r.id} className="py-2 text-xs">
                    <Link href={`/automacoes/execucoes/${r.id}`} className="flex items-center justify-between gap-2 rounded-lg px-1 py-0.5 transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                      <span className="min-w-0">
                        <span className="font-medium">{r.contactLabel}</span>
                        {r.reason && <span className="block text-danger">{r.reason}</span>}
                      </span>
                      <span className={`shrink-0 rounded-full px-2 py-0.5 ${runStatusBadge[r.status]}`}>{runStatusLabel[r.status]}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            <Link href={`/automacoes/execucoes?automation=${a.id}`} className="link mt-3 inline-block text-xs">Ver todas as execuções desta automação</Link>
          </div>
        </div>
      </div>
    </div>
  );
}
