import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { aiConversations, aiConversationTurns, knowledgeCollections } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { outcomeLabel, outcomeBadge, usageChannelLabel } from "@/lib/ai-conversations";
import { flagConversation, unflagConversation, createFaqFromConversation } from "@/lib/actions/ai-conversations";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Conversa de IA" };
const fmtWhen = (d: Date) => new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

export default async function ConversaDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { id } = await params;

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

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        backHref="/ia/conversas"
        backLabel="Voltar"
        title={conv.contactName}
        subtitle={`${conv.agentName} · ${usageChannelLabel[conv.channel]} · ${fmtWhen(conv.startedAt)}`}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${outcomeBadge[conv.outcome]}`}>{outcomeLabel[conv.outcome]}</span>
        {conv.hadGuardrail && <span className="rounded bg-amber-100 px-2 py-1 text-xs text-amber-800">guardrail acionado</span>}
        {conv.hadError && <span className="rounded bg-red-100 px-2 py-1 text-xs text-red-800">erro técnico</span>}
        {conv.flagged && <span className="rounded bg-red-100 px-2 py-1 text-xs text-red-800">sinalizada para revisão</span>}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Transcrito anotado */}
        <div className="space-y-3 lg:col-span-2">
          {turns.map((t) => {
            const a = t.annotation;
            const isAgent = t.role === "agent";
            const isSystem = t.role === "system";
            return (
              <div key={t.id} className={`card p-4 ${isAgent ? "border-brand-100" : ""}`}>
                <p className="mb-1 text-xs font-medium opacity-60">
                  {isAgent ? "IA" : isSystem ? "Sistema" : conv.contactName}
                </p>
                <p className="whitespace-pre-wrap text-sm">{t.text}</p>

                {a && (
                  <div className="mt-3 space-y-1.5 border-t border-black/10 pt-3 text-xs">
                    {a.flowLabel && (
                      <p><span className="opacity-60">Fluxo:</span> {a.flowLabel}</p>
                    )}
                    {a.retrieved && a.retrieved.length > 0 && (
                      <p><span className="opacity-60">Conhecimento usado:</span> {a.retrieved.join("; ")}</p>
                    )}
                    {a.tool && (
                      <p className={a.tool.blocked ? "text-red-700" : ""}>
                        <span className="opacity-60">Ação:</span> {a.tool.label}
                        {a.tool.args ? ` (${a.tool.args})` : ""}
                        {a.tool.blocked ? " — bloqueada (ferramenta não permitida)" : a.tool.result ? ` → ${a.tool.result}` : ""}
                      </p>
                    )}
                    {a.guardrail && <p className="text-amber-700"><span className="opacity-60">Guardrail:</span> {a.guardrail}</p>}
                    {a.handoff && <p className="text-amber-700">Encaminhado para um atendente humano.</p>}
                    {a.error && <p className="text-red-700"><span className="opacity-60">Erro:</span> {a.error}</p>}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Ações corretivas */}
        <div className="space-y-4">
          {/* Sinalizar / remover sinalização */}
          <div className="card p-4">
            <h2 className="text-sm font-medium">Revisão</h2>
            {conv.flagged ? (
              <>
                <p className="mt-2 text-sm opacity-70">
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
                <p className="mt-2 text-sm text-emerald-700">Já virou uma entrada na base de conhecimento.</p>
              ) : collections.length === 0 ? (
                <p className="mt-2 text-sm opacity-60">
                  Crie uma coleção em <Link href="/ia/conhecimento" className="underline">Base de conhecimento</Link> para registrar a resposta.
                </p>
              ) : (
                <form action={createFaqFromConversation} className="mt-3 space-y-2">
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
                <p className="mt-2 text-sm opacity-70">
                  Abra o agente para ajustar instrução, conhecimento ou ferramenta e reproduzir a conversa no sandbox antes de publicar.
                </p>
                <Link href={`/ia/agentes/${conv.agentId}`} className="btn btn-sm btn-outline mt-3">
                  Abrir o agente <IconArrowRight className="h-4 w-4" />
                </Link>
              </>
            ) : (
              <p className="mt-2 text-sm opacity-60">
                O agente desta conversa não está mais disponível. Reproduza a mensagem no sandbox de um agente publicado em{" "}
                <Link href="/ia/agentes" className="underline">Agentes de IA</Link>.
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
