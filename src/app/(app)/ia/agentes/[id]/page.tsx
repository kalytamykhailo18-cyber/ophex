import Link from "next/link";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { notFound } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiAgents, aiAgentVersions, subscriptions, knowledgeCollections, knowledgeCollectionAgents } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import {
  updateAgentConfig,
  toggleTool,
  publishAgent,
  pauseAgent,
  resumeAgent,
  rollbackAgent,
  renameAgent,
  deleteAgent,
} from "@/lib/actions/ai-agents";
import {
  agentStatusLabel,
  agentStatusBadge,
  agentRoleLabel,
  TONE_PRESETS,
  MODEL_TIERS,
  modelTierLabel,
  TOOL_CATALOG,
  toolRiskLabel,
  toolRiskBadge,
  FLOW_KEYS,
  flowLabel,
  CHANNEL_OPTIONS,
  channelLabel,
  validateForPublish,
  planAllowsTool,
  planAllowsTier,
  PLANS_HINT,
} from "@/lib/ai-agents";
import SandboxChat from "@/components/ia/SandboxChat";
import FormGuard from "@/components/ia/FormGuard";
import PageHeader from "@/components/PageHeader";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconX, IconSparkles } from "@/components/icons";
import type { PlanId } from "@/lib/billing";

export const metadata = { title: "Editor de agente" };

const STEPS = [
  { id: "identidade", label: "Identidade" },
  { id: "instrucoes", label: "Instruções e objetivos" },
  { id: "restricoes", label: "Restrições e aviso" },
  { id: "vendas", label: "Vendas" },
  { id: "flows", label: "Situações" },
  { id: "ferramentas", label: "Ferramentas" },
  { id: "conhecimento", label: "Conhecimento" },
  { id: "handoff", label: "Passagem para humano" },
  { id: "canais", label: "Canais" },
  { id: "custo", label: "Modelo e custo" },
];

export default async function AgentBuilderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { id } = await params;

  const rows = await db.select().from(aiAgents).where(and(eq(aiAgents.id, id), tenantFilter(user, aiAgents.companyId, aiAgents.clinicId))).limit(1);
  const a = rows[0];
  if (!a) notFound();

  const planRows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, user.companyId)).limit(1);
  const plan: PlanId = (planRows[0]?.plan as PlanId) ?? "profissional";

  const versions = await db.select().from(aiAgentVersions).where(eq(aiAgentVersions.agentId, id)).orderBy(desc(aiAgentVersions.version));

  // Coleções de conhecimento que este agente pode usar (atribuídas ou de toda a empresa).
  const kbCollections = await db
    .select({ id: knowledgeCollections.id, name: knowledgeCollections.name, scope: knowledgeCollections.scope, assignedAgent: knowledgeCollectionAgents.agentId })
    .from(knowledgeCollections)
    .leftJoin(knowledgeCollectionAgents, and(eq(knowledgeCollectionAgents.collectionId, knowledgeCollections.id), eq(knowledgeCollectionAgents.agentId, id)))
    // Escopo de clínica como na lista /ia/conhecimento: sem `tenantFilter` um
    // usuário de clínica via (e "atribuía" no texto) coleções `scope=tenant` de
    // OUTRAS clínicas da empresa — vazamento de nome e lista enganosa.
    .where(tenantFilter(user, knowledgeCollections.companyId, knowledgeCollections.clinicId));
  const attachedCollections = kbCollections.filter((k) => k.scope === "tenant" || k.assignedAgent === id);

  const issues = validateForPublish({ role: a.role, instructions: a.instructions, disclaimer: a.disclaimer, handoffWhen: a.handoffWhen, tools: a.tools, knowledgeNote: a.knowledgeNote });
  const canPublish = issues.length === 0;
  const flowsByKey = Object.fromEntries((a.flows ?? []).map((f) => [f.key, f]));

  return (
    <div className="stagger">
      <PageHeader backHref="/ia/agentes" backLabel="Voltar" title={a.name} subtitle={`${agentRoleLabel[a.role]} · ${a.publishedVersion > 0 ? `v${a.publishedVersion} publicada` : "nunca publicado"}`}>
      </PageHeader>

      {/* Barra de estado + publicar */}
      <div className="card card-pad mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`badge ${agentStatusBadge[a.status]}`}>{agentStatusLabel[a.status]}</span>
          {a.hasUnpublishedChanges ? <span className="badge badge-warn">Rascunho com alterações não publicadas</span> : <span className="badge badge-muted">Sem alterações pendentes</span>}
          <form action={renameAgent} className="flex items-center gap-1">
            <input type="hidden" name="id" value={a.id} />
            <input name="name" defaultValue={a.name} className="input input-sm w-44" />
            <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Renomeando...">Renomear</SubmitButton>
          </form>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {a.status === "published" ? (
            <form action={pauseAgent}><input type="hidden" name="id" value={a.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Pausando...">Pausar</SubmitButton></form>
          ) : a.publishedVersion > 0 ? (
            <form action={resumeAgent}><input type="hidden" name="id" value={a.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Retomando...">Retomar</SubmitButton></form>
          ) : null}
          <ConfirmSubmitButton
            action={publishAgent}
            fields={{ id: a.id }}
            triggerLabel={a.publishedVersion > 0 ? "Publicar alterações" : "Publicar"}
            triggerClassName="btn btn-sm btn-primary"
            disabled={!canPublish}
            triggerTitle={canPublish ? undefined : "Resolva os itens de validação antes de publicar"}
            title={a.publishedVersion > 0 ? "Publicar as alterações do agente?" : "Publicar o agente de IA?"}
            description={<>O agente passa a atender os pacientes automaticamente nos canais em que está ativo, usando esta versão. Você pode pausar ou reverter depois.</>}
            confirmLabel="Publicar"
            successMessage={a.publishedVersion > 0 ? "Alterações publicadas." : "Agente publicado."}
            danger={false}
          />
        </div>
      </div>

      {/* Validação antes de publicar */}
      {issues.length > 0 ? (
        <div className="mb-5 rounded-xl border border-warn/30 bg-warn-50 px-4 py-3">
          <p className="text-sm font-semibold text-warn">Antes de publicar, resolva:</p>
          <ul className="mt-2 space-y-1 text-sm text-warn">
            {issues.map((i) => (
              <li key={i.code} className="flex items-start gap-2">
                <IconX className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{i.message} <a href={`#${i.step}`} className="link-inherit">Ir para o passo</a></span>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="mb-5 rounded-xl border border-success/30 bg-success-50 px-4 py-3 text-sm text-success">
          Tudo pronto para publicar. Teste à direita antes, se quiser: o teste não tem efeito real.
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Nav de passos */}
        <nav className="hidden lg:col-span-2 lg:block">
          <ul className="sticky top-4 space-y-1 text-sm">
            {STEPS.map((s) => <li key={s.id}><a href={`#${s.id}`} className="block rounded-lg border border-l-2 border-transparent border-l-brand/40 bg-surface-2/50 px-2 py-1 font-medium text-brand transition-all hover:border-line hover:border-l-brand hover:bg-brand-50 hover:translate-x-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">{s.label}</a></li>)}
          </ul>
        </nav>

        {/* Editor */}
        <div className="lg:col-span-6">
          <form id="agent-config-form" action={updateAgentConfig} className="space-y-5">
            <input type="hidden" name="id" value={a.id} />

            <section id="identidade" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="identidade-h">
              <h2 id="identidade-h" className="section-title">Identidade</h2>
              <div><label className="label">Papel</label>
                <select name="role" defaultValue={a.role} className="select">
                  {Object.entries(agentRoleLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div><label className="label">Tom</label>
                <input name="tone" list="tones" defaultValue={a.tone} className="input" />
                <datalist id="tones">{TONE_PRESETS.map((t) => <option key={t} value={t} />)}</datalist>
              </div>
            </section>

            <section id="instrucoes" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="instrucoes-h">
              <h2 id="instrucoes-h" className="section-title">Instruções e objetivos</h2>
              <p className="text-xs text-faint">Em linguagem simples: para que serve este agente e o que ele deve priorizar.</p>
              <textarea name="instructions" rows={5} defaultValue={a.instructions} className="input" placeholder="Ex.: Receber o paciente, entender o que precisa e ajudar a marcar a consulta. Não dar orientação clínica." />
            </section>

            <section id="restricoes" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="restricoes-h">
              <h2 id="restricoes-h" className="section-title">Restrições e aviso obrigatório</h2>
              <div><label className="label">O que o agente nunca deve fazer ou dizer</label>
                <textarea name="guardrails" rows={3} defaultValue={a.guardrails} className="input" placeholder="Ex.: Nunca dar diagnóstico. Nunca prometer resultado. Não informar preço fora do conhecimento." />
              </div>
              <div><label className="label">Aviso obrigatório (disclaimer)</label>
                <textarea name="disclaimer" rows={2} defaultValue={a.disclaimer} className="input" placeholder="Ex.: Sou um assistente virtual da clínica e não substituo uma avaliação médica." />
              </div>
            </section>

            <section id="vendas" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="vendas-h">
              <h2 id="vendas-h" className="section-title">Comportamento de vendas</h2>
              <p className="text-xs text-faint">Como apresentar serviços e conduzir objeções e o agendamento. (Mais importante para o papel de Vendas.)</p>
              <textarea name="salesBehavior" rows={3} defaultValue={a.salesBehavior} className="input" placeholder="Ex.: Apresentar pelo benefício. Diante de objeção de preço, reforçar valor e oferecer opção. Nunca pressionar." />
              <div data-discount-ceiling>
                <label className="label" htmlFor="discountCeilingPct">Teto de desconto do agente (%)</label>
                <input id="discountCeilingPct" name="discountCeilingPct" type="number" min={0} max={100} defaultValue={a.discountCeilingPct} className="input w-32" />
                <p className="mt-1 text-xs text-faint">O máximo que este agente pode conceder sozinho numa cobrança. 0 = sem desconto. Acima do teto, a cobrança é barrada e passada para a equipe.</p>
              </div>
            </section>

            <section id="flows" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="flows-h">
              <h2 id="flows-h" className="section-title">Situações</h2>
              <p className="text-xs text-faint">Ligue as situações que este agente cobre e dê uma instrução por situação.</p>
              {FLOW_KEYS.map((key) => {
                const f = flowsByKey[key];
                return (
                  <div key={key} className="rounded-lg border border-line p-3 transition-colors has-[:checked]:border-brand has-[:checked]:bg-brand-50/40">
                    <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
                      <input type="checkbox" name="flowEnabled" value={key} defaultChecked={f?.enabled ?? false} className="h-4 w-4" />
                      {flowLabel[key]}
                    </label>
                    <textarea name={`flow_${key}`} rows={2} defaultValue={f?.instructions ?? ""} className="input mt-2" placeholder={`Como agir em "${flowLabel[key]}"...`} />
                  </div>
                );
              })}
            </section>

            <section id="conhecimento" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="conhecimento-h">
              <h2 id="conhecimento-h" className="section-title">Conhecimento</h2>
              <p className="text-xs text-faint">O que o agente pode usar para responder (serviços, preços, horários).</p>
              <div className="rounded-lg border border-line p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-ink">Coleções disponíveis</span>
                  <Link href="/ia/conhecimento" className="link text-xs">Gerenciar base de conhecimento</Link>
                </div>
                {attachedCollections.length === 0 ? (
                  <p className="mt-1 text-xs text-faint">Nenhuma coleção disponível para este agente ainda. Crie e atribua coleções na base de conhecimento.</p>
                ) : (
                  <div className="mt-2 flex flex-wrap gap-1">
                    {attachedCollections.map((k) => <span key={k.id} className="badge badge-muted">{k.name}{k.scope === "tenant" ? " (empresa)" : ""}</span>)}
                  </div>
                )}
              </div>
              <label className="label">Nota rápida (complementa as coleções)</label>
              <textarea name="knowledgeNote" rows={3} defaultValue={a.knowledgeNote} className="input" placeholder="Ex.: Consulta ortopédica R$ 350. Atendemos de seg a sex, 8h-18h. Endereço: ..." />
            </section>

            <section id="canais" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="canais-h">
              <h2 id="canais-h" className="section-title">Canais</h2>
              <p className="text-xs text-faint">Onde este agente responde. Para a grade completa de cobertura por horário (comercial e fora dele), use <a href="/ia/canais" className="link">Canais e cobertura</a>.</p>
              <div className="flex flex-wrap gap-3">
                {CHANNEL_OPTIONS.map((c) => (
                  <label key={c} className="flex items-center gap-2 text-sm text-ink">
                    <input type="checkbox" name="channels" value={c} defaultChecked={(a.channels ?? []).includes(c)} className="h-4 w-4" />
                    {channelLabel[c]}
                  </label>
                ))}
              </div>
            </section>

            <section id="handoff" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="handoff-h">
              <h2 id="handoff-h" className="section-title">Passagem para humano (handoff)</h2>
              <div><label className="label">Quando passar para um humano</label>
                <textarea name="handoffWhen" rows={2} defaultValue={a.handoffWhen} className="input" placeholder="Ex.: Dúvida clínica, reclamação, pedido fora do script, ou a pedido do paciente." />
              </div>
              <div><label className="label">Para quem / qual fila</label>
                <input name="handoffTarget" defaultValue={a.handoffTarget} className="input" placeholder="Ex.: Fila de atendimento / recepção" />
              </div>
              <div><label className="label">Fora do horário</label>
                <input name="afterHours" defaultValue={a.afterHours} className="input" placeholder="Ex.: Responder que retornamos no próximo dia útil e abrir tarefa." />
              </div>
            </section>

            <section id="custo" className="card card-pad space-y-3 scroll-mt-24" aria-labelledby="custo-h">
              <h2 id="custo-h" className="section-title">Modelo e custo</h2>
              <p className="text-xs text-faint">Uma escolha simples de qualidade vs. custo; nós cuidamos do resto por baixo dos panos.</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {MODEL_TIERS.map((m) => {
                  const locked = !planAllowsTier(plan, m.key);
                  return (
                    <label key={m.key} className={`rounded-lg border p-3 transition-colors ${locked ? "border-line text-faint" : "cursor-pointer border-line hover:border-brand hover:bg-brand-50/40 has-[:checked]:border-[1.5px] has-[:checked]:border-brand has-[:checked]:bg-brand-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-brand"} `}>
                      <span className="flex items-center gap-2 text-sm font-medium text-ink">
                        <input type="radio" name="modelTier" value={m.key} defaultChecked={a.modelTier === m.key} disabled={locked} />
                        {m.label}
                      </span>
                      <span className="mt-1 block text-[11px] text-faint">{m.hint}</span>
                      {locked ? <span className="mt-1 block text-[11px] text-warn">Disponível no plano Profissional+</span> : null}
                    </label>
                  );
                })}
              </div>
              <div><label className="label">Limite de mensagens por conversa</label>
                <input name="perConversationLimit" type="number" min={1} max={200} defaultValue={a.perConversationLimit} className="input w-32" />
              </div>
            </section>

            <div className="sticky bottom-3 flex items-center justify-end gap-3">
              <FormGuard formId="agent-config-form" />
              <SubmitButton className="btn btn-primary shadow-lg" pendingLabel="Salvando...">Salvar rascunho</SubmitButton>
            </div>
          </form>

          {/* Ferramentas: concessão individual (plano + least privilege + auditoria) */}
          <section id="ferramentas" className="card card-pad mt-5 space-y-2 scroll-mt-24" aria-labelledby="ferramentas-h">
            <h2 id="ferramentas-h" className="section-title">Ferramentas (ações)</h2>
            <p className="text-xs text-faint">O que o agente pode fazer. A IA nunca grava a partir de texto livre: ela pede uma destas ações e o backend valida. Ações de dinheiro e sensíveis vêm desligadas.</p>
            <ul className="space-y-2">
              {TOOL_CATALOG.map((t) => {
                const on = a.tools.includes(t.key);
                const allowed = planAllowsTool(plan, t.key);
                return (
                  <li key={t.key} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-ink">{t.label}</span>
                        <span className={`badge ${toolRiskBadge[t.risk]}`}>{toolRiskLabel[t.risk]}</span>
                      </div>
                      <div className="text-xs text-faint">{t.desc}</div>
                      {!allowed ? <div className="text-[11px] text-warn">Bloqueada neste plano ({PLANS_HINT[t.minPlan]}).</div> : null}
                    </div>
                    {allowed ? (
                      <form action={toggleTool}>
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="tool" value={t.key} />
                        <SubmitButton className={`btn btn-sm ${on ? "btn-outline" : "btn-ghost"}`} pendingLabel="...">{on ? "Desligar" : "Ligar"}</SubmitButton>
                      </form>
                    ) : (
                      <span className="badge badge-muted">Bloqueada</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          {/* Histórico de versões + rollback */}
          <section className="card card-pad mt-5 space-y-2" aria-labelledby="agente-versoes-h">
            <h2 id="agente-versoes-h" className="section-title">Versões</h2>
            {versions.length === 0 ? (
              <p className="text-sm text-faint">Nenhuma versão publicada ainda.</p>
            ) : (
              <ul className="space-y-2">
                {versions.map((v) => {
                  const s = (v.snapshot ?? {}) as Record<string, unknown>;
                  const vIssues = validateForPublish({
                    role: s.role as typeof a.role,
                    instructions: String(s.instructions ?? ""),
                    disclaimer: String(s.disclaimer ?? ""),
                    handoffWhen: String(s.handoffWhen ?? ""),
                    tools: (s.tools as string[]) ?? [],
                    knowledgeNote: String(s.knowledgeNote ?? ""),
                  });
                  return (
                  <li key={v.id} className="flex items-center justify-between gap-2 border-b border-line pb-2 text-sm last:border-0">
                    <div>
                      <span className="font-medium text-ink">v{v.version}</span>
                      {v.version === a.publishedVersion ? <span className="ml-2 badge badge-success">Em produção</span> : null}
                      <div className="text-xs text-faint">{v.note} · {v.publishedByName ?? "—"} · {new Date(v.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })}</div>
                    </div>
                    {v.version !== a.publishedVersion ? (
                      vIssues.length ? (
                        <span className="shrink-0 text-xs text-warn" title={vIssues.map((i) => i.message).join(" ")}>Não pode reativar: {vIssues[0].message}</span>
                      ) : (
                        <ConfirmSubmitButton
                          action={rollbackAgent}
                          fields={{ id: a.id, version: String(v.version) }}
                          triggerLabel="Reverter para esta"
                          triggerClassName="btn btn-sm btn-ghost"
                          title={`Reverter para a v${v.version}?`}
                          description={<>Publica uma nova versão a partir da v{v.version}. O agente passa a atender com esta configuração nos próximos atendimentos; a versão atual fica guardada no histórico.</>}
                          confirmLabel="Reverter"
                          successMessage={`Agente revertido para a v${v.version}.`}
                          danger={false}
                        />
                      )
                    ) : null}
                  </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Excluir */}
          <div className="mt-5">
            <ConfirmFormButton
              action={deleteAgent}
              fields={{ id: a.id }}
              triggerLabel="Excluir agente"
              title="Excluir este agente?"
              description={<>O agente <strong>{a.name}</strong> e sua configuração serão removidos. As conversas já atendidas são mantidas. Esta ação não pode ser desfeita.</>}
              confirmLabel="Excluir agente"
            />
          </div>
        </div>

        {/* Sandbox ao vivo */}
        <div className="lg:col-span-4">
          <div className="card card-pad sticky top-4">
            <h2 className="flex items-center gap-2 section-title"><IconSparkles className="h-4 w-4 text-[#7c3aed]" /> Teste ao vivo</h2>
            <p className="mb-3 text-xs text-faint">Usa o rascunho atual. Salve para testar as últimas mudanças. Nenhuma ação é real.</p>
            <SandboxChat agentId={a.id} />
          </div>
        </div>
      </div>
    </div>
  );
}
