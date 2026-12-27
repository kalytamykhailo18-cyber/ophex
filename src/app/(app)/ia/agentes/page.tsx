import Link from "next/link";
import { and, desc, eq, gte, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { aiAgents, aiUsageEvents } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { createAgent, duplicateAgent, pauseAgent, resumeAgent, archiveAgent } from "@/lib/actions/ai-agents";
import {
  agentStatusLabel,
  agentStatusBadge,
  agentRoleLabel,
  channelLabel,
  AGENT_TEMPLATES,
} from "@/lib/ai-agents";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconSparkles, IconArrowRight } from "@/components/icons";

export const metadata = { title: "Agentes de IA" };

const fmtWhen = (d: Date | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");

export default async function AgentesPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { status: statusParam } = await searchParams;
  const status = ["draft", "published", "paused"].includes(statusParam ?? "") ? statusParam : "";

  const conds = [tenantFilter(user, aiAgents.companyId, aiAgents.clinicId), isNull(aiAgents.archivedAt)];
  if (status) conds.push(eq(aiAgents.status, status as "draft" | "published" | "paused"));
  const rows = await db.select().from(aiAgents).where(and(...conds)).orderBy(desc(aiAgents.updatedAt));

  const counts = { all: 0, published: 0, draft: 0, paused: 0 };
  const allRows = await db.select({ status: aiAgents.status }).from(aiAgents).where(and(tenantFilter(user, aiAgents.companyId, aiAgents.clinicId), isNull(aiAgents.archivedAt)));
  counts.all = allRows.length;
  for (const r of allRows) counts[r.status as "published" | "draft" | "paused"]++;

  // Uso real por agente nos últimos 30 dias (substitui o antigo "sem dados ainda"
  // fixo): soma as requisições registradas em aiUsageEvents.
  const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const usageRows = await db
    .select({ agentId: aiUsageEvents.agentId, n: sql<number>`coalesce(sum(${aiUsageEvents.requests}), 0)::int` })
    .from(aiUsageEvents)
    .where(and(eq(aiUsageEvents.companyId, user.companyId), gte(aiUsageEvents.createdAt, since)))
    .groupBy(aiUsageEvents.agentId);
  const usageByAgent = new Map<string, number>();
  for (const u of usageRows) if (u.agentId) usageByAgent.set(u.agentId, u.n);

  const filterLink = (key: string, label: string, n: number) => (
    <Link href={key ? `/ia/agentes?status=${key}` : "/ia/agentes"} aria-current={status === key || (!status && !key) || undefined} className="chip">
      {label} <span className="ml-0.5 text-xs opacity-70">{n}</span>
    </Link>
  );

  return (
    <div>
      <PageHeader backHref="/ia" backLabel="Inteligência" title="Agentes de IA" subtitle="Crie, teste e publique os agentes que atendem a clínica. Cada mudança é rascunho até você publicar.">
        <Link href="/ia" className="btn btn-outline">Visão geral</Link>
      </PageHeader>

      {counts.all === 0 ? (
        <FirstUse />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            {filterLink("", "Todos", counts.all)}
            {filterLink("published", "Publicados", counts.published)}
            {filterLink("draft", "Rascunhos", counts.draft)}
            {filterLink("paused", "Pausados", counts.paused)}
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="stagger-cards space-y-3 lg:col-span-2">
              {rows.length === 0 ? (
                <div className="empty"><p className="text-sm font-medium text-ink">Nenhum agente neste filtro</p><Link href="/ia/agentes" className="btn btn-sm btn-outline mt-3">Ver todos os agentes</Link></div>
              ) : rows.map((a) => {
                const flowsOn = (a.flows ?? []).filter((f) => f.enabled).length;
                const used = usageByAgent.get(a.id) ?? 0;
                return (
                  <div key={a.id} className="card card-pad">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link href={`/ia/agentes/${a.id}`} className="font-semibold text-brand underline decoration-brand/25 decoration-1 underline-offset-2 transition-colors hover:decoration-brand">{a.name}</Link>
                          <span className={`badge ${agentStatusBadge[a.status]}`}>{agentStatusLabel[a.status]}</span>
                          {a.hasUnpublishedChanges && a.publishedVersion > 0 ? <span className="badge badge-warn">Alterações não publicadas</span> : null}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
                          <span>{agentRoleLabel[a.role]}</span>
                          <span>{(a.channels ?? []).length ? (a.channels ?? []).map((c) => channelLabel[c] ?? c).join(", ") : "Sem canal"}</span>
                          <span>{flowsOn} situações</span>
                          <span>Editado por {a.lastEditedByName ?? "—"} em {fmtWhen(a.lastEditedAt)}</span>
                          <span className="text-muted" data-agent-usage={used}>{used > 0 ? `Uso (30 dias): ${used} ${used === 1 ? "ação" : "ações"}` : "Sem uso nos últimos 30 dias"}</span>
                        </div>
                      </div>
                      <Link href={`/ia/agentes/${a.id}`} className="btn btn-sm btn-outline shrink-0">Abrir <IconArrowRight className="h-4 w-4" /></Link>
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {a.status === "published" ? (
                        <form action={pauseAgent}><input type="hidden" name="id" value={a.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Pausando...">Pausar</SubmitButton></form>
                      ) : a.status === "paused" ? (
                        // Só um agente PAUSADO pode ser retomado. Um rascunho puro não
                        // tem o que "retomar" — o botão só fazia uma escrita no-op e
                        // parecia uma ação; quem edita o rascunho usa "Abrir".
                        <form action={resumeAgent}><input type="hidden" name="id" value={a.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Retomando...">{a.publishedVersion > 0 ? "Retomar" : "Continuar rascunho"}</SubmitButton></form>
                      ) : null}
                      <form action={duplicateAgent}><input type="hidden" name="id" value={a.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Duplicando...">Duplicar</SubmitButton></form>
                      <ConfirmSubmitButton
                        action={archiveAgent}
                        fields={{ id: a.id }}
                        triggerLabel="Arquivar"
                        triggerClassName="btn btn-sm btn-danger-ghost"
                        title="Arquivar este agente?"
                        description={`"${a.name}" sai do ar, é desconectado de todos os canais e deixa esta lista. Se quiser usá-lo de novo, será preciso recriá-lo e reconectar os canais.`}
                        confirmLabel="Arquivar"
                        successMessage={`Agente "${a.name}" arquivado.`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div>
              <CreateCard />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function CreateCard() {
  return (
    <form action={createAgent} className="card card-pad space-y-2">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><IconSparkles className="h-4 w-4 text-[#7c3aed]" /> Novo agente</h3>
      <div><label className="label">Nome</label><input name="name" required className="input" placeholder="Ex.: Recepção WhatsApp" /></div>
      <div>
        <label className="label">Começar de</label>
        <select name="template" className="select" defaultValue="reception">
          <option value="">Em branco</option>
          {AGENT_TEMPLATES.map((t) => <option key={t.key} value={t.key}>{t.title}</option>)}
        </select>
      </div>
      <p className="text-[11px] text-faint">O agente nasce como rascunho. Nada atende pacientes até você testar e publicar.</p>
      <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Criando...">Criar agente</SubmitButton>
    </form>
  );
}

function FirstUse() {
  return (
    <div className="mx-auto max-w-2xl">
      <div className="empty mb-5">
        <IconSparkles className="mx-auto h-8 w-8 text-accent" />
        <p className="mt-2 text-sm font-medium text-ink">Nenhum agente ainda</p>
        <p className="text-xs text-faint">Crie o primeiro agente a partir de um modelo. Você edita tudo em linguagem simples, testa num ambiente seguro e só então publica.</p>
      </div>
      <div className="stagger-cards grid grid-cols-1 gap-3 sm:grid-cols-3">
        {AGENT_TEMPLATES.map((t) => (
          <form key={t.key} action={createAgent} className="card card-pad flex flex-col">
            <input type="hidden" name="template" value={t.key} />
            <input type="hidden" name="name" value={t.title} />
            <h3 className="text-sm font-semibold text-ink">{t.title}</h3>
            <p className="mt-1 flex-1 text-xs text-faint">{t.description}</p>
            <SubmitButton className="btn btn-sm btn-primary mt-3 w-full" pendingLabel="Criando...">Usar este modelo</SubmitButton>
          </form>
        ))}
      </div>
    </div>
  );
}
