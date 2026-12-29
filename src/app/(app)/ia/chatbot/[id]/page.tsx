import { notFound } from "next/navigation";
import { and, asc, desc, eq } from "drizzle-orm";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { db } from "@/db";
import { chatbotFlows, chatbotNodes, chatbotFlowVersions, subscriptions } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import {
  renameFlow,
  updateFlowMeta,
  setStartNode,
  pauseFlow,
  resumeFlow,
  deleteFlow,
  publishFlow,
  rollbackFlow,
  addNode,
  updateNode,
  deleteNode,
  addOption,
  deleteOption,
} from "@/lib/actions/chatbot";
import {
  nodeKindLabel,
  nodeKindBadge,
  fallbackLabel,
  chatbotActions,
  CHANNEL_OPTIONS,
  channelLabel,
  validateFlow,
  type FlowNode,
} from "@/lib/chatbot";
import { agentStatusLabel, agentStatusBadge, planAllowsTool } from "@/lib/ai-agents";
import ChatbotTester from "@/components/ia/ChatbotTester";
import PageHeader from "@/components/PageHeader";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconX } from "@/components/icons";
import type { PlanId } from "@/lib/billing";

export const metadata = { title: "Editor de fluxo" };

export default async function ChatbotEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { id } = await params;

  const fRows = await db.select().from(chatbotFlows).where(and(eq(chatbotFlows.id, id), tenantFilter(user, chatbotFlows.companyId, chatbotFlows.clinicId))).limit(1);
  const f = fRows[0];
  if (!f) notFound();

  const nodeRows = await db.select().from(chatbotNodes).where(eq(chatbotNodes.flowId, id)).orderBy(asc(chatbotNodes.position));
  const nodes: FlowNode[] = nodeRows.map((n) => ({ id: n.id, kind: n.kind, title: n.title, message: n.message, action: n.action, options: n.options ?? [], nextNodeId: n.nextNodeId }));
  const versions = await db.select().from(chatbotFlowVersions).where(eq(chatbotFlowVersions.flowId, id)).orderBy(desc(chatbotFlowVersions.version));

  const planRows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, user.companyId)).limit(1);
  const plan: PlanId = (planRows[0]?.plan as PlanId) ?? "profissional";

  const issues = validateFlow({ startNodeId: f.startNodeId, fallback: f.fallback }, nodes, plan);
  const canPublish = issues.length === 0;
  const nodeTitle = new Map(nodes.map((n) => [n.id, n.title]));
  const actions = chatbotActions();

  return (
    <div className="stagger">
      <PageHeader backHref="/ia/chatbot" backLabel="Voltar" title={f.name} subtitle={`Chatbot de menu · ${f.publishedVersion > 0 ? `v${f.publishedVersion} publicada` : "nunca publicado"}`}>
      </PageHeader>

      <div className="card card-pad mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`badge ${agentStatusBadge[f.status]}`}>{agentStatusLabel[f.status]}</span>
          {f.hasUnpublishedChanges ? <span className="badge badge-warn">Rascunho com alterações não publicadas</span> : <span className="badge badge-muted">Sem alterações pendentes</span>}
          <form action={renameFlow} className="flex items-center gap-1">
            <input type="hidden" name="id" value={f.id} />
            <input name="name" defaultValue={f.name} className="input input-sm w-44" />
            <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Renomeando...">Renomear</SubmitButton>
          </form>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {f.status === "published" ? (
            <form action={pauseFlow}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Pausando...">Pausar</SubmitButton></form>
          ) : f.publishedVersion > 0 ? (
            <form action={resumeFlow}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Retomando...">Retomar</SubmitButton></form>
          ) : null}
          <ConfirmSubmitButton
            action={publishFlow}
            fields={{ id: f.id }}
            triggerLabel={f.publishedVersion > 0 ? "Publicar alterações" : "Publicar"}
            triggerClassName="btn btn-sm btn-primary"
            disabled={!canPublish}
            triggerTitle={canPublish ? undefined : "Resolva os itens de validação antes de publicar"}
            title={f.publishedVersion > 0 ? "Publicar as alterações do chatbot?" : "Publicar o chatbot?"}
            description={<>O chatbot passa a responder os pacientes automaticamente nos canais em que está ativo, usando esta versão. Você pode pausar ou reverter depois.</>}
            confirmLabel="Publicar"
            successMessage={f.publishedVersion > 0 ? "Alterações publicadas." : "Chatbot publicado."}
            danger={false}
          />
        </div>
      </div>

      {issues.length > 0 ? (
        <div className="mb-5 rounded-xl border border-warn/30 bg-warn-50 px-4 py-3">
          <p className="text-sm font-semibold text-warn">Antes de publicar, resolva:</p>
          <ul className="mt-2 space-y-1 text-sm text-warn">
            {issues.map((i, idx) => <li key={idx} className="flex items-start gap-2"><IconX className="mt-0.5 h-4 w-4 shrink-0" /><span>{i.message}{i.nodeId ? <> <a href={`#node-${i.nodeId}`} className="link-inherit">Ir para o nó</a></> : null}</span></li>)}
          </ul>
        </div>
      ) : (
        <div className="mb-5 rounded-xl border border-success/30 bg-success-50 px-4 py-3 text-sm text-success">Fluxo válido: todo caminho leva a uma resposta ou a um humano. Teste à direita antes de publicar.</div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {/* Meta do fluxo */}
          <form action={updateFlowMeta} className="card card-pad space-y-3">
            <h2 className="section-title">Configuração do fluxo</h2>
            <input type="hidden" name="id" value={f.id} />
            <div>
              <label className="label">Canais</label>
              <div className="flex flex-wrap gap-3">
                {CHANNEL_OPTIONS.map((c) => (
                  <label key={c} className="flex items-center gap-2 text-sm text-ink"><input type="checkbox" name="channels" value={c} defaultChecked={(f.channels ?? []).includes(c)} className="h-4 w-4" />{channelLabel[c]}</label>
                ))}
              </div>
            </div>
            <div>
              <label className="label">Quando o paciente digita algo fora do menu</label>
              <select name="fallback" defaultValue={f.fallback} className="select">
                {Object.entries(fallbackLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Salvando...">Salvar configuração</SubmitButton>
          </form>

          {/* Nós */}
          <div className="stagger-cards space-y-3">
            <h2 className="section-title">Nós do fluxo</h2>
            {nodes.length === 0 ? <div className="empty"><p className="text-sm text-ink">Nenhum nó. Adicione o primeiro abaixo (vira o início).</p></div> : null}
            {nodes.map((n) => (
              <div key={n.id} id={`node-${n.id}`} className={`card card-pad scroll-mt-20 transition-colors ${f.startNodeId === n.id ? "border-[1.5px] border-brand bg-brand-50/30" : ""}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`badge ${nodeKindBadge[n.kind]}`}>{nodeKindLabel[n.kind]}</span>
                    <span className="font-medium text-ink">{n.title}</span>
                    {f.startNodeId === n.id ? <span className="badge badge-success">Início</span> : null}
                  </div>
                  <div className="flex items-center gap-2">
                    {f.startNodeId !== n.id ? (
                      <form action={setStartNode}><input type="hidden" name="id" value={f.id} /><input type="hidden" name="nodeId" value={n.id} /><SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Definindo...">Definir como início</SubmitButton></form>
                    ) : null}
                    <ConfirmSubmitButton
                      action={deleteNode}
                      fields={{ id: n.id }}
                      triggerLabel={<IconX className="h-4 w-4" />}
                      triggerClassName="btn btn-sm btn-danger-ghost"
                      triggerProps={{ "aria-label": `Remover nó ${n.title}` }}
                      triggerTitle="Remover nó"
                      title="Remover este nó do fluxo?"
                      description={`"${n.title}" e sua configuração serão removidos, e as opções e ligações que apontam para ele são desfeitas. Esta ação não pode ser desfeita.`}
                      confirmLabel="Remover nó"
                      successMessage={`Nó "${n.title}" removido.`}
                    />
                  </div>
                </div>

                <form action={updateNode} className="mt-3 space-y-2">
                  <input type="hidden" name="id" value={n.id} />
                  <div><label className="label">Título</label><input name="title" defaultValue={n.title} className="input input-sm" /></div>
                  <div><label className="label">Mensagem ao paciente</label><textarea name="message" rows={2} defaultValue={n.message} className="input" placeholder={n.kind === "handoff" ? "Ex.: Vou te passar para um atendente." : "Texto que o paciente recebe"} /></div>
                  {n.kind === "action" ? (
                    <div><label className="label">Ação (confirmada pelo sistema)</label>
                      <select name="action" defaultValue={n.action ?? ""} className="select">
                        <option value="">— Escolha a ação —</option>
                        {actions.map((t) => {
                          const locked = !planAllowsTool(plan, t.key);
                          return <option key={t.key} value={t.key} disabled={locked}>{t.label}{locked ? " (bloqueada no plano)" : ""}</option>;
                        })}
                      </select>
                    </div>
                  ) : null}
                  {n.kind !== "handoff" ? (
                    <div><label className="label">Próximo nó {n.kind === "message" ? "(se não usar opções)" : "(após a ação)"}</label>
                      <select name="nextNodeId" defaultValue={n.nextNodeId ?? "none"} className="select">
                        <option value="none">— Encerrar aqui —</option>
                        {nodes.filter((o) => o.id !== n.id).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                      </select>
                    </div>
                  ) : null}
                  <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Salvando...">Salvar nó</SubmitButton>
                </form>

                {/* Opções (ramificações) — só para nós de menu */}
                {n.kind === "message" ? (
                  <div className="mt-3 border-t border-line pt-3">
                    <p className="label">Opções do menu</p>
                    {n.options.length === 0 ? <p className="text-xs text-faint">Sem opções. Use opções para ramificar, ou "Próximo nó" para seguir direto.</p> : (
                      <ul className="space-y-1">
                        {n.options.map((o, idx) => (
                          <li key={idx} className="flex items-center justify-between gap-2 text-sm">
                            <span className="text-ink">{o.label} <span className="text-faint">→ {o.targetNodeId ? (nodeTitle.get(o.targetNodeId) ?? "(inválido)") : "(sem destino)"}</span></span>
                            <ConfirmSubmitButton
                              action={deleteOption}
                              fields={{ nodeId: n.id, index: String(idx) }}
                              triggerLabel={<IconX className="h-4 w-4" />}
                              triggerClassName="text-muted transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-danger rounded"
                              triggerProps={{ "aria-label": `Remover opção ${o.label}` }}
                              triggerTitle="Remover opção"
                              title="Remover esta opção do menu?"
                              description={`A ramificação "${o.label}" será removida deste menu. Esta ação não pode ser desfeita.`}
                              confirmLabel="Remover opção"
                              successMessage={`Opção "${o.label}" removida.`}
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                    <form action={addOption} className="mt-2 flex flex-wrap items-end gap-2">
                      <input type="hidden" name="nodeId" value={n.id} />
                      <div className="flex-1"><label className="label">Rótulo</label><input name="label" required className="input input-sm" placeholder="Ex.: Agendar" /></div>
                      <div><label className="label">Leva a</label>
                        {/* required + placeholder desabilitado: uma opção de menu
                            sem destino vira "dangling_option" no validador do fluxo
                            (chatbot.ts) — bloquear já no formulário evita criar o
                            beco sem saída em vez de só avisar na publicação. */}
                        <select name="targetNodeId" required defaultValue="" className="select">
                          <option value="" disabled>— Escolha —</option>
                          {nodes.filter((o) => o.id !== n.id).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
                        </select>
                      </div>
                      <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Adicionando...">Adicionar opção</SubmitButton>
                    </form>
                  </div>
                ) : null}
              </div>
            ))}

            {/* Adicionar nó */}
            <form action={addNode} className="card card-pad flex flex-wrap items-end gap-2">
              <input type="hidden" name="flowId" value={f.id} />
              <div className="flex-1"><label className="label">Novo nó</label><input name="title" required className="input input-sm" placeholder="Título do nó" /></div>
              <div><label className="label">Tipo</label>
                <select name="kind" className="select" defaultValue="message">
                  <option value="message">Menu / mensagem</option>
                  <option value="action">Ação</option>
                  <option value="handoff">Passar para humano</option>
                </select>
              </div>
              <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Adicionando...">Adicionar nó</SubmitButton>
            </form>
          </div>

          {/* Versões */}
          <section className="card card-pad space-y-2" aria-labelledby="chatbot-versoes-h">
            <h2 id="chatbot-versoes-h" className="section-title">Versões</h2>
            {versions.length === 0 ? <p className="text-sm text-faint">Nenhuma versão publicada ainda.</p> : (
              <ul className="space-y-2">
                {versions.map((v) => {
                  const s = (v.snapshot ?? {}) as { flow?: Record<string, unknown>; nodes?: FlowNode[] };
                  const vIssues = s.nodes
                    ? validateFlow({ startNodeId: (s.flow?.startNodeId as string | null) ?? null, fallback: String(s.flow?.fallback ?? "") }, s.nodes, plan)
                    : [];
                  return (
                  <li key={v.id} className="flex items-center justify-between gap-2 border-b border-line pb-2 text-sm last:border-0">
                    <div>
                      <span className="font-medium text-ink">v{v.version}</span>
                      {v.version === f.publishedVersion ? <span className="ml-2 badge badge-success">Em produção</span> : null}
                      <div className="text-xs text-faint">{v.note} · {v.publishedByName ?? "—"} · {new Date(v.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })}</div>
                    </div>
                    {v.version !== f.publishedVersion ? (
                      vIssues.length ? (
                        <span className="shrink-0 text-xs text-warn" title={vIssues.map((i) => i.message).join(" ")}>Não pode reativar: {vIssues[0].message}</span>
                      ) : (
                        <ConfirmSubmitButton
                          action={rollbackFlow}
                          fields={{ id: f.id, version: String(v.version) }}
                          triggerLabel="Reverter para esta"
                          triggerClassName="btn btn-sm btn-ghost"
                          title={`Reverter para a v${v.version}?`}
                          description={<>Publica uma nova versão a partir da v{v.version}. O chatbot passa a responder com esta configuração nos próximos atendimentos; a versão atual fica guardada no histórico.</>}
                          confirmLabel="Reverter"
                          successMessage={`Chatbot revertido para a v${v.version}.`}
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

          <ConfirmFormButton
            action={deleteFlow}
            fields={{ id: f.id }}
            triggerLabel="Excluir fluxo"
            title="Excluir este fluxo?"
            description={<>O fluxo <strong>{f.name}</strong> e seus nós serão removidos. Esta ação não pode ser desfeita.</>}
            confirmLabel="Excluir fluxo"
          />
        </div>

        {/* Testador */}
        <div className="lg:col-span-1">
          <div className="card card-pad sticky top-4">
            <h2 className="section-title mb-3">Testar</h2>
            <ChatbotTester nodes={nodes} startNodeId={f.startNodeId} fallback={f.fallback} />
          </div>
        </div>
      </div>
    </div>
  );
}
