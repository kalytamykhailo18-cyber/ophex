import Link from "next/link";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { chatbotFlows, chatbotNodes } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { createFlow, duplicateFlow, pauseFlow, resumeFlow, archiveFlow } from "@/lib/actions/chatbot";
import { channelLabel, FLOW_TEMPLATES } from "@/lib/chatbot";
import { agentStatusLabel, agentStatusBadge } from "@/lib/ai-agents";
import FilterLink from "@/components/relatorios/FilterLink";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import { IconMessage, IconArrowRight } from "@/components/icons";

export const metadata = { title: "Chatbot de menu" };

export default async function ChatbotListPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { status: statusParam } = await searchParams;
  const status = ["draft", "published", "paused"].includes(statusParam ?? "") ? statusParam : "";

  const conds = [tenantFilter(user, chatbotFlows.companyId, chatbotFlows.clinicId), isNull(chatbotFlows.archivedAt)];
  if (status) conds.push(eq(chatbotFlows.status, status as "draft" | "published" | "paused"));
  const flows = await db.select().from(chatbotFlows).where(and(...conds)).orderBy(desc(chatbotFlows.updatedAt));

  const nodeRows = await db.select({ flowId: chatbotNodes.flowId }).from(chatbotNodes).where(eq(chatbotNodes.companyId, user.companyId));
  const nodeCount = new Map<string, number>();
  for (const n of nodeRows) nodeCount.set(n.flowId, (nodeCount.get(n.flowId) ?? 0) + 1);

  // Contagem por situação sobre todos os fluxos não arquivados (independente do
  // filtro ativo), para alimentar as abas de filtro — a capacidade de filtrar
  // por ?status já existia, mas não tinha como ser acionada na tela.
  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      draft: sql<number>`count(*) filter (where ${chatbotFlows.status} = 'draft')::int`,
      published: sql<number>`count(*) filter (where ${chatbotFlows.status} = 'published')::int`,
      paused: sql<number>`count(*) filter (where ${chatbotFlows.status} = 'paused')::int`,
    })
    .from(chatbotFlows)
    .where(and(tenantFilter(user, chatbotFlows.companyId, chatbotFlows.clinicId), isNull(chatbotFlows.archivedAt)));
  const statusTabs: { key: string; label: string; count: number }[] = [
    { key: "", label: "Todos", count: counts?.total ?? 0 },
    { key: "draft", label: "Rascunhos", count: counts?.draft ?? 0 },
    { key: "published", label: "Publicados", count: counts?.published ?? 0 },
    { key: "paused", label: "Pausados", count: counts?.paused ?? 0 },
  ];

  const empty = flows.length === 0 && !status;

  return (
    <div>
      <PageHeader backHref="/ia" backLabel="Inteligência" title="Chatbot de menu" subtitle="A alternativa estruturada e sem IA: menus, respostas fixas e ações confirmadas pelo sistema. Pode trabalhar sozinho ou com um agente de IA.">
        <Link href="/ia" className="btn btn-outline">Visão geral</Link>
      </PageHeader>

      {empty ? (
        <div className="mx-auto max-w-xl">
          <div className="empty mb-5">
            <IconMessage className="mx-auto h-8 w-8 text-brand" />
            <p className="mt-2 text-sm font-medium text-ink">Nenhum fluxo ainda</p>
            <p className="text-xs text-faint">Comece do modelo de recepção (menu de abertura, agendamento, horário e atendente) ou do zero.</p>
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {FLOW_TEMPLATES.map((t) => (
              <form key={t.key} action={createFlow} className="card card-pad flex flex-col">
                <input type="hidden" name="template" value={t.key} />
                <input type="hidden" name="name" value={t.title} />
                <h3 className="text-sm font-semibold text-ink">{t.title}</h3>
                <p className="mt-1 flex-1 text-xs text-faint">{t.description}</p>
                <SubmitButton className="btn btn-sm btn-primary mt-3 w-full" pendingLabel="Criando...">Usar este modelo</SubmitButton>
              </form>
            ))}
            <form action={createFlow} className="card card-pad flex flex-col">
              <input type="hidden" name="template" value="" />
              <input type="hidden" name="name" value="Novo fluxo" />
              <h3 className="text-sm font-semibold text-ink">Começar do zero</h3>
              <p className="mt-1 flex-1 text-xs text-faint">Um fluxo em branco para você montar os nós.</p>
              <SubmitButton className="btn btn-sm btn-outline mt-3 w-full" pendingLabel="Criando...">Criar em branco</SubmitButton>
            </form>
          </div>
        </div>
      ) : (
        <>
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs" data-flow-filters>
          <span className="opacity-50">Situação:</span>
          {statusTabs.map((tab) => (
            <FilterLink
              key={tab.key || "all"}
              href={tab.key ? `/ia/chatbot?status=${tab.key}` : "/ia/chatbot"}
              active={(status ?? "") === tab.key}
              data-flow-filter={tab.key || "all"}
            >
              {tab.label} <span className="tabular-nums opacity-70">{tab.count}</span>
            </FilterLink>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="stagger-cards space-y-3 lg:col-span-2">
            {flows.length === 0 ? (
              <div className="empty"><p className="text-sm font-medium text-ink">Nenhum fluxo neste filtro</p><Link href="/ia/chatbot" className="btn btn-sm btn-outline mt-3">Ver todos os fluxos</Link></div>
            ) : flows.map((f) => (
              <div key={f.id} className="card card-pad">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/ia/chatbot/${f.id}`} className="font-medium text-ink hover:underline">{f.name}</Link>
                      <span className={`badge ${agentStatusBadge[f.status]}`}>{agentStatusLabel[f.status]}</span>
                      {f.hasUnpublishedChanges && f.publishedVersion > 0 ? <span className="badge badge-warn">Alterações não publicadas</span> : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
                      <span>{nodeCount.get(f.id) ?? 0} nós</span>
                      <span>{(f.channels ?? []).length ? (f.channels ?? []).map((c) => channelLabel[c] ?? c).join(", ") : "Sem canal"}</span>
                    </div>
                  </div>
                  <Link href={`/ia/chatbot/${f.id}`} className="btn btn-sm btn-ghost shrink-0">Abrir <IconArrowRight className="h-4 w-4" /></Link>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {f.status === "published" ? (
                    <form action={pauseFlow}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Pausando...">Pausar</SubmitButton></form>
                  ) : f.status === "paused" ? (
                    // Só um fluxo PAUSADO pode ser retomado. Um rascunho puro não tem o
                    // que "retomar" — o botão só fazia uma escrita no-op e parecia ação;
                    // quem edita o rascunho usa "Abrir".
                    <form action={resumeFlow}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Retomando...">{f.publishedVersion > 0 ? "Retomar" : "Continuar rascunho"}</SubmitButton></form>
                  ) : null}
                  <form action={duplicateFlow}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Duplicando...">Duplicar</SubmitButton></form>
                  <ConfirmFormButton
                    action={archiveFlow}
                    fields={{ id: f.id }}
                    triggerLabel="Arquivar"
                    triggerClassName="btn btn-sm btn-danger-ghost"
                    title="Arquivar este chatbot?"
                    description={`"${f.name}" sai do ar, é desconectado de todos os canais e deixa esta lista. Se quiser usá-lo de novo, será preciso recriá-lo e reconectar os canais.`}
                    confirmLabel="Arquivar"
                  />
                </div>
              </div>
            ))}
          </div>

          <div>
            <form action={createFlow} className="card card-pad space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconMessage className="h-4 w-4 text-[#2563eb]" /> Novo fluxo</h3>
              <div><label className="label">Nome</label><input name="name" required className="input" placeholder="Ex.: Atendimento WhatsApp" /></div>
              <div><label className="label">Começar de</label>
                <select name="template" className="select" defaultValue="reception">
                  <option value="">Em branco</option>
                  {FLOW_TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.title}</option>)}
                </select>
              </div>
              <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Criando...">Criar fluxo</SubmitButton>
            </form>
          </div>
        </div>
        </>
      )}
    </div>
  );
}
