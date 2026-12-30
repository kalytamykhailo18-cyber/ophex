import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { aiConversations, aiConversationTurns, knowledgeCollections, knowledgeSources } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { outcomeLabel, outcomeBadge, usageChannelLabel } from "@/lib/ai-conversations";
import { flagConversation, unflagConversation, createFaqFromConversation } from "@/lib/actions/ai-conversations";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Conversa de IA" };
const fmtWhen = (d: Date) => new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

export default async function ConversaDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ faq?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { id } = await params;
  const { faq } = await searchParams;
  // O atalho "pergunta sem resposta → FAQ" foi recusado pelo teto de fontes do
  // plano: mostra o motivo em vez de um clique sem efeito (createFaqFromConversation
  // redireciona com ?faq=limite quando atKnowledgeSourceCap).
  const faqCapBlocked = faq === "limite";

  const [conv] = await db
    .select()
    .from(aiConversations)
    .where(and(eq(aiConversations.id, id), tenantFilter(user, aiConversations.companyId, aiConversations.clinicId)))
    .limit(1);
  if (!conv) notFound();

  const turns = await db
    .select()
    .from(aiConversationTurns)
    .where(eq(aiConversationTurns.conversationId, id))
    .orderBy(asc(aiConversationTurns.position));

  const collections = await db
    .select({ id: knowledgeCollections.id, name: knowledgeCollections.name })
    .from(knowledgeCollections)
    .where(tenantFilter(user, knowledgeCollections.companyId, knowledgeCollections.clinicId))
    .orderBy(asc(knowledgeCollections.name));

  // Quando a pergunta já virou FAQ, descobrimos ONDE ela ficou e SE já está ativa —
  // a entrada nasce "processing" (precisa indexar; e confirmar LGPD se sensível),
  // então dizer só "pronto" engana: a IA ainda não a usa. Localizamos a fonte pela
  // pergunta (mesmo título) para apontar a coleção e o passo que falta.
  let kbEntry:
    | { collectionId: string; collectionName: string; status: string; enabled: boolean; needsConsent: boolean }
    | null = null;
  if (conv.resolvedToKnowledge && conv.unansweredQuestion && collections.length > 0) {
    // Restrito às coleções visíveis desta clínica: sem isto, duas clínicas com a
    // MESMA pergunta virada em FAQ poderiam fazer o `desc(createdAt).limit(1)`
    // pegar a fonte da OUTRA clínica — nome cairia em "a coleção" e o botão
    // "Abrir" apontaria para uma coleção que o usuário não acessa (404).
    const [src] = await db
      .select({
        collectionId: knowledgeSources.collectionId,
        status: knowledgeSources.status,
        enabled: knowledgeSources.enabled,
        sensitiveFlagged: knowledgeSources.sensitiveFlagged,
        sensitiveConfirmed: knowledgeSources.sensitiveConfirmed,
      })
      .from(knowledgeSources)
      .where(and(eq(knowledgeSources.companyId, user.companyId), inArray(knowledgeSources.collectionId, collections.map((c) => c.id)), eq(knowledgeSources.type, "faq"), eq(knowledgeSources.title, conv.unansweredQuestion)))
      .orderBy(desc(knowledgeSources.createdAt))
      .limit(1);
    if (src) {
      kbEntry = {
        collectionId: src.collectionId,
        collectionName: collections.find((c) => c.id === src.collectionId)?.name ?? "a coleção",
        status: src.status,
        enabled: src.enabled,
        needsConsent: src.sensitiveFlagged && !src.sensitiveConfirmed,
      };
    }
  }

  return (
    <div className="mx-auto max-w-4xl stagger">
      <PageHeader
        backHref="/ia/conversas"
        backLabel="Voltar"
        title={conv.contactName}
        subtitle={`${conv.agentName} · ${usageChannelLabel[conv.channel]} · ${fmtWhen(conv.startedAt)}`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${outcomeBadge[conv.outcome]}`}>{outcomeLabel[conv.outcome]}</span>
        {conv.hadGuardrail && <span className="badge badge-warn">guardrail acionado</span>}
        {conv.hadError && <span className="badge badge-danger">erro técnico</span>}
        {conv.flagged && <span className="badge badge-danger">sinalizada para revisão</span>}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Transcrito anotado */}
        <div className="stagger-cards space-y-3 lg:col-span-2">
          {turns.map((t) => {
            const a = t.annotation;
            const isAgent = t.role === "agent";
            const isSystem = t.role === "system";
            return (
              <div key={t.id} className={`card p-4 ${isAgent ? "border-brand-100 bg-brand-50/40" : ""}`}>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-faint">
                  {isAgent ? "IA" : isSystem ? "Sistema" : conv.contactName}
                </p>
                <p className="whitespace-pre-wrap text-sm">{t.text}</p>

                {a && (
                  <div className="mt-3 space-y-1.5 border-t border-line pt-3 text-xs">
                    {a.flowLabel && (
                      <p><span className="text-muted">Fluxo:</span> {a.flowLabel}</p>
                    )}
                    {a.retrieved && a.retrieved.length > 0 && (
                      <p><span className="text-muted">Conhecimento usado:</span> {a.retrieved.join("; ")}</p>
                    )}
                    {a.tool && (
                      <p className={a.tool.blocked ? "text-danger" : ""}>
                        <span className="text-muted">Ação:</span> {a.tool.label}
                        {a.tool.args ? ` (${a.tool.args})` : ""}
                        {a.tool.blocked ? " — bloqueada (ferramenta não permitida)" : a.tool.result ? ` → ${a.tool.result}` : ""}
                      </p>
                    )}
                    {a.guardrail && <p className="text-warn"><span className="text-muted">Guardrail:</span> {a.guardrail}</p>}
                    {a.handoff && <p className="text-warn">Encaminhado para um atendente humano.</p>}
                    {a.error && <p className="text-danger"><span className="text-muted">Erro:</span> {a.error}</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Ações corretivas */}
        <div className="stagger-cards space-y-4">
          {/* Encaminhamento para humano: motivo + atalho para o thread do inbox.
              O dado existe (handoffReason + waConversationId), mas sem isto o
              revisor não vê por que a IA passou o caso nem o que o atendente
              fez depois. */}
          {(conv.outcome === "handed_off" || conv.handoffReason || conv.waConversationId) && (
            <div className="card p-4" data-handoff-card>
              <h2 className="text-sm font-medium">Encaminhado para atendimento humano</h2>
              {conv.handoffReason ? (
                <p className="mt-2 text-sm"><span className="text-muted">Motivo:</span> {conv.handoffReason}</p>
              ) : (
                <p className="mt-2 text-sm text-muted">Sem motivo registrado.</p>
              )}
              {conv.waConversationId ? (
                <Link href={`/mensagens?c=${conv.waConversationId}`} className="btn btn-sm btn-outline mt-3" data-open-inbox>
                  Ver conversa no inbox <IconArrowRight className="h-4 w-4" />
                </Link>
              ) : (
                <p className="mt-2 text-xs text-faint">A conversa no inbox não está mais disponível.</p>
              )}
            </div>
          )}

          {/* Sinalizar / remover sinalização */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Revisão</h2>
            {conv.flagged ? (
              <>
                <p className="mt-2 text-sm text-muted">
                  Sinalizada por {conv.flaggedByName ?? "—"}{conv.flaggedAt ? ` em ${fmtWhen(conv.flaggedAt)}` : ""}.
                </p>
                {conv.flagNote && <p className="mt-1 text-sm">{conv.flagNote}</p>}
                <form action={unflagConversation} className="mt-3">
                  <input type="hidden" name="conversationId" value={conv.id} />
                  <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Removendo...">Remover sinalização</SubmitButton>
                </form>
              </>
            ) : (
              <form action={flagConversation} className="mt-2 space-y-2">
                <input type="hidden" name="conversationId" value={conv.id} />
                <textarea name="note" rows={2} placeholder="O que ficou errado nesta resposta?" className="input w-full text-sm" />
                <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Sinalizando...">Sinalizar resposta ruim</SubmitButton>
              </form>
            )}
          </div>

          {/* Pergunta sem resposta → conhecimento */}
          {conv.unansweredQuestion && (
            <div className="card p-4">
              <h2 className="text-sm font-medium">Pergunta sem resposta</h2>
              <p className="mt-2 text-sm">{conv.unansweredQuestion}</p>
              {conv.resolvedToKnowledge ? (
                <div className="mt-2 space-y-2" data-kb-resolved>
                  <p className="text-sm text-success">Virou uma entrada na base de conhecimento.</p>
                  {kbEntry ? (
                    kbEntry.status === "ready" && kbEntry.enabled ? (
                      <p className="text-xs text-muted" data-kb-active>
                        A entrada está ativa e a IA já pode usá-la.{" "}
                        <Link href={`/ia/conhecimento/${kbEntry.collectionId}`} className="link">Ver em {kbEntry.collectionName}</Link>.
                      </p>
                    ) : (
                      <div className="rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-xs text-warn" data-kb-needs-index>
                        <p className="font-medium">A entrada ainda não está ativa.</p>
                        <p className="mt-0.5">
                          {kbEntry.needsConsent
                            ? "Confirme o tratamento de dado sensível (LGPD) e conclua a indexação para a IA passar a usá-la."
                            : "Conclua a indexação para a IA passar a usá-la."}
                        </p>
                        <Link href={`/ia/conhecimento/${kbEntry.collectionId}`} className="btn btn-sm btn-outline mt-2">
                          Abrir {kbEntry.collectionName} para concluir <IconArrowRight className="h-4 w-4" />
                        </Link>
                      </div>
                    )
                  ) : (
                    <Link href="/ia/conhecimento" className="link text-xs">Abrir a base de conhecimento</Link>
                  )}
                </div>
              ) : collections.length === 0 ? (
                <p className="mt-2 text-sm text-muted">
                  Crie uma coleção em <Link href="/ia/conhecimento" className="link">Base de conhecimento</Link> para registrar a resposta.
                </p>
              ) : (
                <form action={createFaqFromConversation} className="mt-3 space-y-2">
                  {faqCapBlocked && (
                    <div className="rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-xs text-warn anim-field" role="alert" data-faq-limite>
                      <p className="font-medium">Limite de fontes de conhecimento do plano atingido.</p>
                      <p className="mt-0.5">
                        Faça upgrade do plano ou remova uma fonte em{" "}
                        <Link href="/ia/conhecimento" className="link">Base de conhecimento</Link> para registrar esta resposta.
                      </p>
                    </div>
                  )}
                  <input type="hidden" name="conversationId" value={conv.id} />
                  <select name="collectionId" className="input input-sm w-full" defaultValue={collections[0].id}>
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                  <textarea name="answer" rows={3} placeholder="Resposta correta para essa pergunta" className="input w-full text-sm" required />
                  <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Virar entrada de conhecimento</SubmitButton>
                </form>
              )}
            </div>
          )}

          {/* Ajustar o agente / verificar no sandbox */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Corrigir e verificar</h2>
            {conv.agentId ? (
              <>
                <p className="mt-2 text-sm text-muted">
                  Abra o agente para ajustar instrução, conhecimento ou ferramenta e reproduzir a conversa no sandbox antes de publicar.
                </p>
                <Link href={`/ia/agentes/${conv.agentId}`} className="btn btn-sm btn-outline mt-3">
                  Abrir o agente <IconArrowRight className="h-4 w-4" />
                </Link>
              </>
            ) : (
              <p className="mt-2 text-sm text-muted">
                O agente desta conversa não está mais disponível. Reproduza a mensagem no sandbox de um agente publicado em{" "}
                <Link href="/ia/agentes" className="link">Agentes de IA</Link>.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
