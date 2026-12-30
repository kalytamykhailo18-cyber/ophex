import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { knowledgeCollections, knowledgeSources, subscriptions } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { createCollection } from "@/lib/actions/knowledge";
import { sourceStatusLabel, sourceStatusBadge, sourceTypeLabel, sourceIsActive } from "@/lib/knowledge";
import { PLANS, type PlanId } from "@/lib/billing";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FilterSubmit } from "@/components/ui/FilterSubmit";
import { IconSparkles, IconArrowRight } from "@/components/icons";

export const metadata = { title: "Base de conhecimento" };

export default async function ConhecimentoPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "ai.view");
  const { q } = await searchParams;
  const query = (q ?? "").trim();

  const collections = await db.select().from(knowledgeCollections).where(tenantFilter(user, knowledgeCollections.companyId, knowledgeCollections.clinicId)).orderBy(desc(knowledgeCollections.updatedAt));
  const sources = await db.select().from(knowledgeSources).where(eq(knowledgeSources.companyId, user.companyId));

  const byCollection = new Map<string, { total: number; ready: number }>();
  for (const s of sources) {
    const e = byCollection.get(s.collectionId) ?? { total: 0, ready: 0 };
    e.total++; if (sourceIsActive(s.status, s.enabled)) e.ready++;
    byCollection.set(s.collectionId, e);
  }

  const planRows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, user.companyId)).limit(1);
  const plan: PlanId = (planRows[0]?.plan as PlanId) ?? "profissional";
  const cap = PLANS[plan].limits.files;
  const used = sources.length;
  const atCap = used >= cap;
  // Quem pode de fato trocar o plano (mesma cap da tela de Assinatura): só a esses o
  // "faça upgrade" vira link, para a afordância não levar a uma página sem permissão
  // (regra no-orphan: a visibilidade da entrada casa com a cap do destino).
  const canUpgrade = hasCap(user.capabilities, "billing.manage");

  const colName = new Map(collections.map((c) => [c.id, c.name]));
  // `sources` vem filtrado só por empresa (a fonte não tem clinicId próprio);
  // a visibilidade de clínica mora na coleção. Restringimos a busca às coleções
  // visíveis (colName = conjunto já filtrado por clínica) para um usuário de
  // clínica não ver títulos/trechos de fontes de outra clínica da mesma empresa.
  const matches = query
    ? sources.filter((s) => colName.has(s.collectionId) && (s.title + " " + s.content).toLowerCase().includes(query.toLowerCase())).slice(0, 20)
    : [];

  return (
    <div>
      <PageHeader backHref="/ia" backLabel="Inteligência" title="Base de conhecimento" subtitle="As informações reais da clínica que a IA usa para responder. Atualize sem depender de programador.">
        <Link href="/ia" className="btn btn-outline">Visão geral</Link>
      </PageHeader>

      {/* Uso vs. limite do plano */}
      <div className={`mb-5 rounded-xl border px-4 py-3 text-sm ${atCap ? "border-warn/30 bg-warn-50 text-warn" : "border-line bg-surface-2 text-muted"}`}>
        {used} de {cap} fontes usadas no plano {PLANS[plan].name}.
        {atCap ? (
          canUpgrade ? (
            <>
              {" "}Limite atingido: remova fontes ou{" "}
              <Link href="/configuracoes/assinatura" className="link font-semibold">faça upgrade</Link>{" "}
              para adicionar mais.
            </>
          ) : (
            " Limite atingido: remova fontes, ou peça a quem cuida da assinatura da clínica um plano maior para adicionar mais."
          )
        ) : ""}
      </div>

      {/* Busca */}
      <form className="mb-5 flex items-center gap-2">
        <input name="q" defaultValue={query} className="input flex-1" placeholder="Buscar na base de conhecimento…" aria-label="Buscar na base de conhecimento" />
        <FilterSubmit className="btn btn-outline" pendingLabel="Buscando...">Buscar</FilterSubmit>
        {query ? <Link href="/ia/conhecimento" className="btn btn-ghost shrink-0" data-clear-search>Limpar</Link> : null}
      </form>
      {query ? (
        <div className="card card-pad mb-5">
          <h2 className="section-title mb-2">Resultados para “{query}”</h2>
          {matches.length === 0 ? <p className="text-sm text-faint">Nenhuma fonte corresponde.</p> : (
            <ul className="space-y-1 text-sm">
              {matches.map((m) => {
                // Um acerto numa fonte não-ativa (em processamento, desatualizada,
                // com falha ou desativada) engana: a IA ainda NÃO responde com ela.
                // Mostramos o status para o acerto não passar por "a IA já sabe".
                const active = sourceIsActive(m.status, m.enabled);
                return (
                  <li key={m.id} className="flex items-center justify-between gap-2 border-b border-line pb-1 last:border-0">
                    <span className="min-w-0 text-ink">
                      {m.title}{" "}
                      <span className="text-xs text-faint">· {sourceTypeLabel[m.type]} · {colName.get(m.collectionId) ?? "—"}</span>{" "}
                      <span className={`badge ${active ? "badge-success" : sourceStatusBadge[m.status] ?? "badge-muted"}`} data-source-status>{!m.enabled && m.status === "ready" ? "Desativada" : sourceStatusLabel[m.status]}</span>
                      {!active ? <span className="ml-1 text-xs text-warn" data-source-inactive-hint>a IA ainda não usa</span> : null}
                    </span>
                    <Link href={`/ia/conhecimento/${m.collectionId}`} className="link shrink-0 text-xs">abrir</Link>
                  </li>
                );
              })}
            </ul>
          )}
          {matches.length === 20 ? (
            <p className="mt-2 text-xs text-faint" data-knowledge-search-capped>Mostrando os 20 primeiros resultados. Refine a busca para encontrar outros.</p>
          ) : null}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="stagger-cards space-y-3 lg:col-span-2">
          {collections.length === 0 ? (
            <div className="empty">
              <IconSparkles className="mx-auto h-8 w-8 text-accent" />
              <p className="mt-2 text-sm font-medium text-ink">Nenhuma coleção ainda</p>
              <p className="text-xs text-faint">Crie coleções como “Serviços e preços” ou “Informações da clínica” e adicione fontes. A IA passa a responder com base nelas.</p>
            </div>
          ) : collections.map((c) => {
            const n = byCollection.get(c.id) ?? { total: 0, ready: 0 };
            return (
              <div key={c.id} className="card card-pad group transition-colors hover:border-brand-100">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link href={`/ia/conhecimento/${c.id}`} className="link group-hover:decoration-brand">{c.name}</Link>
                    {c.description ? <p className="mt-0.5 text-xs text-faint">{c.description}</p> : null}
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
                      <span>{n.total} fontes</span>
                      <span className={`badge ${n.ready > 0 ? "badge-success" : "badge-muted"}`}>{n.ready} prontas</span>
                      <span className="badge badge-muted">{c.scope === "tenant" ? "Toda a empresa" : "Agentes atribuídos"}</span>
                    </div>
                  </div>
                  <Link href={`/ia/conhecimento/${c.id}`} className="btn btn-sm btn-ghost shrink-0">Abrir <IconArrowRight className="h-4 w-4" /></Link>
                </div>
              </div>
            );
          })}
        </div>

        <div>
          <form action={createCollection} className="card card-pad space-y-2">
            <h3 className="text-sm font-semibold text-ink">Nova coleção</h3>
            <div><label className="label">Nome</label><input name="name" required className="input" placeholder="Ex.: Serviços e preços" /></div>
            <div><label className="label">Descrição</label><input name="description" className="input" placeholder="Opcional" /></div>
            <div><label className="label">Quem pode usar</label>
              <select name="scope" className="select" defaultValue="agents">
                <option value="agents">Só os agentes atribuídos</option>
                <option value="tenant">Toda a empresa (todos os agentes)</option>
              </select>
            </div>
            <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Criando...">Criar coleção</SubmitButton>
          </form>
        </div>
      </div>
    </div>
  );
}
