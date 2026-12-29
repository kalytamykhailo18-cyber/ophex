import { notFound } from "next/navigation";
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { knowledgeCollections, knowledgeSources, knowledgeCollectionAgents, aiAgents, subscriptions } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import {
  updateCollection,
  deleteCollection,
  addTextSource,
  addFaqSource,
  addLinkSource,
  addFileSource,
  indexSource,
  confirmSensitive,
  editSource,
  replaceSource,
  toggleSourceEnabled,
  deleteSource,
  assignCollectionAgent,
  unassignCollectionAgent,
} from "@/lib/actions/knowledge";
import {
  sourceTypeLabel,
  sourceStatusLabel,
  sourceStatusBadge,
  statusFix,
  humanSize,
  retrieve,
  detectPriceConflicts,
} from "@/lib/knowledge";
import { PLANS, type PlanId } from "@/lib/billing";
import PageHeader from "@/components/PageHeader";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FilterSubmit } from "@/components/ui/FilterSubmit";

export const metadata = { title: "Coleção de conhecimento" };

const fmtWhen = (d: Date | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");

export default async function CollectionDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ preview?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { id } = await params;
  const { preview } = await searchParams;

  const cRows = await db.select().from(knowledgeCollections).where(and(eq(knowledgeCollections.id, id), tenantFilter(user, knowledgeCollections.companyId, knowledgeCollections.clinicId))).limit(1);
  const c = cRows[0];
  if (!c) notFound();

  const sources = await db.select().from(knowledgeSources).where(eq(knowledgeSources.collectionId, id)).orderBy(asc(knowledgeSources.createdAt));
  const conflicts = detectPriceConflicts(sources);

  // Plano / limite de fontes.
  const planRows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, user.companyId)).limit(1);
  const plan: PlanId = (planRows[0]?.plan as PlanId) ?? "profissional";
  const totalRows = await db.select({ id: knowledgeSources.id }).from(knowledgeSources).where(eq(knowledgeSources.companyId, user.companyId));
  const atCap = totalRows.length >= PLANS[plan].limits.files;

  // Agentes para atribuição + já atribuídos.
  // Só agentes vivos: arquivar é terminal (nunca ressuscita), então um agente
  // arquivado não "usa" coleção nenhuma nem deve ser alvo de atribuição — e não
  // deve contar no aviso de impacto da exclusão. Espelha ia/agentes e ia/canais.
  const agents = await db.select({ id: aiAgents.id, name: aiAgents.name }).from(aiAgents).where(and(tenantFilter(user, aiAgents.companyId, aiAgents.clinicId), isNull(aiAgents.archivedAt))).orderBy(asc(aiAgents.name));
  const assignedRows = await db.select({ agentId: knowledgeCollectionAgents.agentId }).from(knowledgeCollectionAgents).where(eq(knowledgeCollectionAgents.collectionId, id));
  const assigned = new Set(assignedRows.map((a) => a.agentId));

  // Quem perde este conhecimento ao excluir a coleção. Escopo "tenant" vale para
  // TODOS os agentes; "agents" só para os atribuídos. Como o conhecimento é
  // congelado no snapshot ao publicar, a exclusão não muda o que o agente já
  // responde AO VIVO — ela vale na PRÓXIMA publicação de cada agente.
  const affectedAgents = c.scope === "tenant" ? agents : agents.filter((a) => assigned.has(a.id));
  const deleteWarning = (
    <>
      A coleção <strong>{c.name}</strong>
      {sources.length > 0 ? <> e suas {sources.length} fonte(s)</> : null} serão removidas para sempre.
      {affectedAgents.length > 0 ? (
        <>
          {" "}
          {c.scope === "tenant"
            ? <>Ela vale para toda a empresa, então os {affectedAgents.length} agente(s) deixam de consultá-la</>
            : <>{affectedAgents.length} agente(s) usam esta coleção ({affectedAgents.map((a) => a.name).join(", ")}) e deixam de consultá-la</>}
          {" "}na próxima publicação de cada um (o que já está publicado continua igual até lá).
        </>
      ) : null}
    </>
  );

  // Pré-visualização de recuperação (retrieval).
  const previewQ = (preview ?? "").trim();
  const hits = previewQ ? retrieve(previewQ, sources.map((s) => ({ id: s.id, title: s.title, content: s.content, status: s.status, enabled: s.enabled }))) : [];

  return (
    <div className="stagger">
      <PageHeader backHref="/ia/conhecimento" backLabel="Voltar" title={c.name} subtitle={c.scope === "tenant" ? "Disponível para toda a empresa" : "Disponível para os agentes atribuídos"}>
      </PageHeader>

      {conflicts.length > 0 ? (
        <div className="mb-5 rounded-xl border border-warn/30 bg-warn-50 px-4 py-3 text-sm text-warn">
          Informações divergentes nesta coleção: valores {conflicts.join(", ")}. A IA não deve adivinhar — ajuste as fontes para um valor único.
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Fontes */}
        <div className="stagger-cards space-y-3 lg:col-span-2">
          <h2 className="section-title">Fontes</h2>
          {sources.length === 0 ? (
            <div className="empty"><p className="text-sm font-medium text-ink">Nenhuma fonte ainda</p><p className="text-xs text-faint">Adicione texto, uma FAQ, um arquivo ou um link ao lado.</p></div>
          ) : sources.map((s) => (
            <div key={s.id} className="card card-pad">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{s.title}</span>
                    <span className="badge badge-muted">{sourceTypeLabel[s.type]}</span>
                    <span className={`badge ${sourceStatusBadge[s.status]}`}>{sourceStatusLabel[s.status]}</span>
                    {!s.enabled ? <span className="badge badge-muted">Desativada</span> : null}
                    {s.version > 1 ? <span className="text-xs text-faint">v{s.version}</span> : null}
                  </div>
                  <div className="mt-1 text-xs text-faint">
                    {s.type === "file" ? `${s.fileName} · ${humanSize(s.sizeBytes)} · ` : ""}
                    {s.type === "link" && s.sourceUrl ? `${s.sourceUrl} · ` : ""}
                    atualizada {fmtWhen(s.updatedAt)}{s.lastIndexedAt ? ` · indexada ${fmtWhen(s.lastIndexedAt)}` : ""}
                  </div>
                  {s.failReason ? <p className="mt-1 text-xs text-danger">{s.failReason} {statusFix.failed}</p> : null}
                  {s.status === "outdated" ? <p className="mt-1 text-xs text-warn">{statusFix.outdated}</p> : null}
                  {s.status === "processing" ? <p className="mt-1 text-xs text-muted">{statusFix.processing} <span className="text-faint">(Fase 4: extração/index real)</span></p> : null}
                  {s.sensitiveFlagged && !s.sensitiveConfirmed ? (
                    <div className="mt-2 rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-xs text-warn">
                      Possível dado sensível detectado (LGPD). Confirme o tratamento antes de indexar.
                      <form action={confirmSensitive} className="mt-1"><input type="hidden" name="id" value={s.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Confirmando...">Confirmar e permitir</SubmitButton></form>
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                {s.status !== "ready" && s.status !== "failed" ? (
                  <form action={indexSource}><input type="hidden" name="id" value={s.id} /><SubmitButton className="btn btn-sm btn-primary" disabled={s.sensitiveFlagged && !s.sensitiveConfirmed} pendingLabel="Indexando...">{s.status === "outdated" ? "Reindexar" : "Concluir indexação"}</SubmitButton></form>
                ) : null}
                {s.status === "ready" ? (
                  <form action={toggleSourceEnabled}><input type="hidden" name="id" value={s.id} /><SubmitButton className="btn btn-sm btn-ghost">{s.enabled ? "Desativar" : "Reativar"}</SubmitButton></form>
                ) : null}
                <details className="inline">
                  <summary className="btn btn-sm btn-ghost cursor-pointer">Editar</summary>
                  <form action={editSource} className="anim-field mt-2 space-y-2 rounded-lg border border-line p-3">
                    <input type="hidden" name="id" value={s.id} />
                    <input name="title" defaultValue={s.title} className="input input-sm" />
                    <textarea name="content" rows={3} defaultValue={s.content} className="input" />
                    <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Salvando...">Salvar (fica desatualizada até reindexar)</SubmitButton>
                  </form>
                </details>
                {/* Substituir o conteúdo por uma NOVA versão (replaceSource): diferente
                    de Editar — registra uma versão nova (v{n+1}, visível no selo acima) e
                    volta a fonte para a fila de indexação. É também a saída para uma fonte
                    que FALHOU na extração (o aviso pede para reenviar o conteúdo): sem este
                    controle a ação existia mas não tinha como ser acionada na tela. */}
                <details className="inline">
                  <summary className="btn btn-sm btn-ghost cursor-pointer">Substituir</summary>
                  <form action={replaceSource} className="anim-field mt-2 space-y-2 rounded-lg border border-line p-3">
                    <input type="hidden" name="id" value={s.id} />
                    <textarea name="content" rows={3} defaultValue={s.content} className="input" aria-label={`Novo conteúdo de ${s.title}`} />
                    <p className="text-[11px] text-faint">Cria a versão v{s.version + 1} e reindexa. Use quando o conteúdo mudou de verdade (ou a fonte falhou); para um ajuste pequeno, use Editar.</p>
                    <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Substituindo...">Substituir conteúdo (nova versão)</SubmitButton>
                  </form>
                </details>
                <ConfirmSubmitButton
                  action={deleteSource}
                  fields={{ id: s.id }}
                  triggerLabel="Remover"
                  triggerClassName="btn btn-sm btn-danger-ghost"
                  title="Remover esta fonte?"
                  description={<>A fonte <strong>{s.title}</strong> sai da coleção e os agentes deixam de consultá-la. Esta ação não pode ser desfeita.</>}
                  confirmLabel="Remover fonte"
                  successMessage="Fonte removida."
                />
              </div>
            </div>
          ))}

          {/* Pré-visualização de recuperação */}
          <div className="card card-pad">
            <h2 className="section-title mb-2">Pré-visualizar recuperação</h2>
            <p className="mb-2 text-xs text-faint">Digite uma pergunta de paciente e veja quais trechos a IA usaria para responder.</p>
            <form className="flex items-center gap-2">
              <input name="preview" defaultValue={previewQ} aria-label="Pergunta de teste para a recuperação" className="input input-sm flex-1" placeholder="Ex.: Quanto custa a consulta?" />
              <FilterSubmit className="btn btn-sm btn-outline" pendingLabel="Buscando...">Pré-visualizar</FilterSubmit>
              {previewQ ? <a href={`/ia/conhecimento/${c.id}`} className="btn btn-sm btn-ghost shrink-0" data-preview-clear>Limpar</a> : null}
            </form>
            {previewQ ? (
              hits.length === 0 ? (
                <p className="mt-3 text-sm text-warn">Nada encontrado para essa pergunta. A IA diria que não sabe e passaria para um humano. Considere adicionar uma fonte.</p>
              ) : (
                <ul className="mt-3 space-y-2">
                  {hits.map((h) => (
                    <li key={h.id} className="rounded-lg border border-line p-2 text-sm">
                      <div className="font-medium text-ink">{h.title}</div>
                      <div className="text-xs text-muted">{h.snippet}</div>
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </div>
        </div>

        {/* Lateral: adicionar fonte, escopo/atribuição */}
        <div className="stagger-cards space-y-4">
          <div className="card card-pad space-y-3">
            <h3 className="text-sm font-semibold text-ink">Adicionar fonte</h3>
            {atCap ? <p className="text-xs text-warn">Limite de fontes do plano atingido. Remova alguma ou faça upgrade.</p> : null}

            <details open>
              <summary className="link w-fit cursor-pointer text-xs font-medium">Texto</summary>
              <form action={addTextSource} className="anim-field mt-2 space-y-2">
                <input type="hidden" name="collectionId" value={c.id} />
                <input name="title" required className="input input-sm" placeholder="Título (ex.: Tabela de preços)" />
                <textarea name="content" required rows={3} className="input" placeholder="Cole aqui o texto (ex.: Consulta R$ 350...)" />
                <SubmitButton className="btn btn-sm btn-primary w-full" disabled={atCap} pendingLabel="Adicionando...">Adicionar texto</SubmitButton>
              </form>
            </details>

            <details>
              <summary className="link w-fit cursor-pointer text-xs font-medium">FAQ (pergunta e resposta)</summary>
              <form action={addFaqSource} className="anim-field mt-2 space-y-2">
                <input type="hidden" name="collectionId" value={c.id} />
                <input name="question" required className="input input-sm" placeholder="Pergunta" />
                <textarea name="answer" required rows={2} className="input" placeholder="Resposta" />
                <SubmitButton className="btn btn-sm btn-primary w-full" disabled={atCap} pendingLabel="Adicionando...">Adicionar FAQ</SubmitButton>
              </form>
            </details>

            <details>
              <summary className="link w-fit cursor-pointer text-xs font-medium">Link do site</summary>
              <form action={addLinkSource} className="anim-field mt-2 space-y-2">
                <input type="hidden" name="collectionId" value={c.id} />
                <input name="url" type="url" required className="input input-sm" placeholder="https://..." />
                <input name="title" className="input input-sm" placeholder="Título (opcional)" />
                <p className="text-xs text-muted">O conteúdo da página é lido automaticamente.</p>
                <SubmitButton className="btn btn-sm btn-primary w-full" disabled={atCap} pendingLabel="Lendo a página...">Adicionar link</SubmitButton>
              </form>
            </details>

            <details>
              <summary className="link w-fit cursor-pointer text-xs font-medium">Arquivo (PDF/Word/TXT)</summary>
              <form action={addFileSource} className="anim-field mt-2 space-y-2">
                <input type="hidden" name="collectionId" value={c.id} />
                <input name="file" type="file" required accept=".pdf,.docx,.txt,.md,.csv" className="input input-sm" />
                <p className="text-xs text-muted">PDF, Word (.docx), TXT, MD ou CSV. Até 10 MB. O texto é extraído automaticamente.</p>
                <SubmitButton className="btn btn-sm btn-primary w-full" disabled={atCap} pendingLabel="Enviando e lendo...">Enviar arquivo</SubmitButton>
              </form>
            </details>
          </div>

          {/* Escopo da coleção */}
          <form action={updateCollection} className="card card-pad space-y-2">
            <h3 className="text-sm font-semibold text-ink">Coleção</h3>
            <input type="hidden" name="id" value={c.id} />
            <input name="name" defaultValue={c.name} className="input input-sm" />
            <input name="description" defaultValue={c.description} className="input input-sm" placeholder="Descrição" />
            <select name="scope" defaultValue={c.scope} className="select">
              <option value="agents">Só os agentes atribuídos</option>
              <option value="tenant">Toda a empresa</option>
            </select>
            <SubmitButton className="btn btn-sm btn-outline w-full" pendingLabel="Salvando...">Salvar coleção</SubmitButton>
          </form>

          {/* Atribuição a agentes (quando scope = agents) */}
          {c.scope === "agents" ? (
            <div className="card card-pad space-y-2">
              <h3 className="text-sm font-semibold text-ink">Agentes que usam esta coleção</h3>
              {agents.length === 0 ? <p className="text-xs text-faint">Nenhum agente criado ainda.</p> : (
                <ul className="space-y-1">
                  {agents.map((ag) => (
                    <li key={ag.id} className="flex items-center justify-between gap-2 text-sm">
                      <span className="text-ink">{ag.name}</span>
                      {assigned.has(ag.id) ? (
                        <form action={unassignCollectionAgent}><input type="hidden" name="collectionId" value={c.id} /><input type="hidden" name="agentId" value={ag.id} /><SubmitButton className="btn btn-sm btn-ghost">Remover</SubmitButton></form>
                      ) : (
                        <form action={assignCollectionAgent}><input type="hidden" name="collectionId" value={c.id} /><input type="hidden" name="agentId" value={ag.id} /><SubmitButton className="btn btn-sm btn-outline">Atribuir</SubmitButton></form>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <div className="card card-pad text-xs text-muted">Esta coleção está disponível para toda a empresa (todos os agentes).</div>
          )}

          <ConfirmFormButton
            action={deleteCollection}
            fields={{ id: c.id }}
            triggerLabel="Excluir coleção"
            triggerClassName="btn btn-sm btn-danger-ghost w-full"
            title="Excluir esta coleção?"
            description={<>{deleteWarning} Esta ação não pode ser desfeita.</>}
            confirmLabel="Excluir coleção"
          />
        </div>
      </div>
    </div>
  );
}
