import Link from "next/link";
import { and, count, desc, eq, gte, ilike, lte, notLike, or, like, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { auditLogs } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { likeContains } from "@/lib/sql-like";
import { parseSaoPauloLocal } from "@/lib/tz";
import LinkPending from "@/components/ui/LinkPending";
import { FilterSubmit } from "@/components/ui/FilterSubmit";
import PageHeader from "@/components/PageHeader";
import {
  AUDIT_CATEGORIES,
  AUDIT_PREFIXES,
  prefixesForCategory,
  isAiAction,
  actionLabel,
  DANGER_ACTIONS,
  type AuditCategory,
} from "@/lib/audit-review";

export const metadata = { title: "Auditoria" };

type SP = { cat?: string; q?: string; from?: string; to?: string; ai?: string; pg?: string };

function fmt(d: Date): string {
  return d.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Sao_Paulo",
  });
}

const PAGE_SIZE = 50;

export default async function AuditoriaPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  const sp = await searchParams;

  const cat = (sp.cat ?? "").trim() as AuditCategory | "";
  const q = (sp.q ?? "").trim();
  const aiOnly = sp.ai === "1";

  // Filtros aplicados no banco: empresa (isolamento), data, busca textual e categoria.
  const conds: SQL[] = [eq(auditLogs.companyId, user.companyId)];
  if (q.length >= 1) {
    const term = likeContains(q);
    const textMatch = or(ilike(auditLogs.detail, term), ilike(auditLogs.actorName, term), ilike(auditLogs.action, term));
    if (textMatch) conds.push(textMatch);
  }
  // Datas do filtro são dias do calendário de SÃO PAULO (a lista mostra createdAt
  // em SP). parseSaoPauloLocal interpreta a parede SP e devolve o instante UTC real;
  // `new Date("...T00:00:00")` no servidor (UTC) ficava 3h deslocado — incluía o fim
  // do dia anterior SP e cortava as últimas 3h do dia pedido.
  if (sp.from) {
    const d = parseSaoPauloLocal(`${sp.from}T00:00:00`);
    if (d) conds.push(gte(auditLogs.createdAt, d));
  }
  if (sp.to) {
    const d = parseSaoPauloLocal(`${sp.to}T23:59:59`);
    if (d) conds.push(lte(auditLogs.createdAt, d));
  }
  // "Apenas IA": ações do runtime/gestão do agente (prefixos ai./ai_agent. ou ator "Agente:").
  if (aiOnly) {
    const aiMatch = or(like(auditLogs.action, "ai.%"), like(auditLogs.action, "ai_agent.%"), like(auditLogs.actorName, "Agente:%"));
    if (aiMatch) conds.push(aiMatch);
  }
  // Categoria vem do prefixo da action (antes do 1º ponto), agora resolvida em SQL
  // para que a paginação seja correta. "outros" = nenhum prefixo conhecido.
  if (cat) {
    if (cat === "outros") {
      for (const p of AUDIT_PREFIXES) conds.push(notLike(auditLogs.action, `${p}.%`));
    } else {
      const prefixes = prefixesForCategory(cat as AuditCategory);
      const catMatch = prefixes.length ? or(...prefixes.map((p) => like(auditLogs.action, `${p}.%`))) : sql`false`;
      if (catMatch) conds.push(catMatch);
    }
  }
  const where = and(...conds);

  const pgParam = Math.max(1, parseInt(sp.pg ?? "1", 10) || 1);
  const [countRow] = await db.select({ n: count() }).from(auditLogs).where(where);
  const totalEvents = Number(countRow?.n ?? 0);
  const pageCount = Math.max(1, Math.ceil(totalEvents / PAGE_SIZE));
  const page = Math.min(pgParam, pageCount);

  const events = await db
    .select({
      id: auditLogs.id,
      actorName: auditLogs.actorName,
      action: auditLogs.action,
      detail: auditLogs.detail,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .where(where)
    .orderBy(desc(auditLogs.createdAt))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);

  // Total de ações de IA no período/empresa (para o rótulo "todas revisáveis").
  const aiCountRow = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(auditLogs)
    .where(and(eq(auditLogs.companyId, user.companyId), or(like(auditLogs.action, "ai.%"), like(auditLogs.action, "ai_agent.%"), like(auditLogs.actorName, "Agente:%"))!));
  const aiTotal = aiCountRow[0]?.n ?? 0;

  const anyFilter = Boolean(cat || q || sp.from || sp.to || aiOnly);

  const qs = (patch: Partial<SP>) => {
    const base: Record<string, string> = {};
    if (cat) base.cat = cat;
    if (q) base.q = q;
    if (sp.from) base.from = sp.from;
    if (sp.to) base.to = sp.to;
    if (aiOnly) base.ai = "1";
    const merged = { ...base, ...patch } as Record<string, string>;
    const clean = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== "" && v != null));
    const s = new URLSearchParams(clean).toString();
    return s ? `?${s}` : "";
  };

  return (
    <div className="stagger">
      <PageHeader
        backHref="/configuracoes"
        backLabel="Administração"
        title="Auditoria"
        subtitle="Registro de toda ação sensível, incluindo cada ação da IA. Filtre por categoria, período ou texto para revisar."
      >
        <a href={`/configuracoes/auditoria/export${qs({})}`} className="btn btn-outline" data-audit-export>Exportar CSV</a>
      </PageHeader>

      {/* ---- Filtros --------------------------------------------------------- */}
      <form method="get" className="card card-pad mb-4 space-y-3" data-audit-filters>
        <div className="flex flex-wrap items-end gap-2">
          <label className="block text-xs">Categoria
            <select name="cat" defaultValue={cat} className="input input-sm ml-0 mt-0.5 block w-56" aria-label="Categoria">
              <option value="">Todas as categorias</option>
              {AUDIT_CATEGORIES.map((c) => (
                <option key={c.key} value={c.key}>{c.label}</option>
              ))}
            </select>
          </label>
          <label className="block text-xs">Buscar (ator, detalhe ou ação)
            <input name="q" defaultValue={q} placeholder="Ex.: Maria, consentimento, ai.tool" className="input input-sm mt-0.5 block w-64" aria-label="Buscar" />
          </label>
          <label className="block text-xs">De
            <input type="date" name="from" defaultValue={sp.from ?? ""} className="input input-sm mt-0.5 block" aria-label="De" />
          </label>
          <label className="block text-xs">Até
            <input type="date" name="to" defaultValue={sp.to ?? ""} className="input input-sm mt-0.5 block" aria-label="Até" />
          </label>
          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" name="ai" value="1" defaultChecked={aiOnly} className="checkbox" /> Apenas IA
          </label>
          <FilterSubmit className="btn btn-sm btn-outline" pendingLabel="Filtrando...">Filtrar</FilterSubmit>
          <Link href="/configuracoes/auditoria" className="btn btn-sm btn-ghost">Limpar</Link>
        </div>
        <p className="text-[11px] text-faint" data-ai-total>
          {aiTotal} {aiTotal === 1 ? "ação da IA registrada" : "ações da IA registradas"} nesta empresa — toda chamada de ferramenta do agente é auditada e revisável aqui.
        </p>
      </form>

      {events.length === 0 ? (
        <div className="card card-pad" data-audit-empty>
          {anyFilter ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted">Nenhum evento para os filtros escolhidos.</p>
              <Link href="/configuracoes/auditoria" className="btn btn-sm btn-outline" data-audit-empty-clear>Limpar filtros</Link>
            </div>
          ) : (
            <p className="text-sm text-muted">Nenhuma ação sensível foi registrada ainda. Conforme a equipe e a IA agem, os eventos aparecem aqui.</p>
          )}
        </div>
      ) : (
        <div className="card overflow-hidden">
          <div className="border-b border-line px-4 py-2 text-[11px] text-faint" data-audit-count>
            {totalEvents} evento(s){pageCount > 1 ? ` — página ${page} de ${pageCount}` : ""} — do mais recente ao mais antigo.
          </div>
          <ul className="divide-y divide-line" data-audit-list>
            {events.map((e) => {
              const denied = DANGER_ACTIONS.has(e.action);
              const ai = isAiAction(e.action, e.actorName);
              return (
                <li key={e.id} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3" data-audit-row data-audit-action={e.action}>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-medium ${
                          denied ? "bg-danger-50 text-danger" : ai ? "bg-warn-50 text-warn" : "bg-brand-50 text-brand"
                        }`}
                      >
                        {actionLabel(e.action)}
                      </span>
                      {ai && <span className="rounded-md bg-warn-50 px-1.5 py-0.5 text-[10px] font-semibold text-warn" data-ai-badge>IA</span>}
                      <span className="text-sm font-medium text-ink">{e.actorName}</span>
                    </div>
                    <p className="mt-1 text-sm text-muted">{e.detail}</p>
                  </div>
                  <time className="shrink-0 text-[11px] text-faint" dateTime={e.createdAt.toISOString()}>{fmt(e.createdAt)}</time>
                </li>
              );
            })}
          </ul>
          {pageCount > 1 ? (
            <nav className="flex items-center justify-between gap-3 border-t border-line px-4 py-2 text-sm" aria-label="Paginação da auditoria" data-audit-pagination>
              <span className="text-muted">{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, totalEvents)} de {totalEvents}</span>
              <div className="flex items-center gap-2">
                {page > 1 ? (
                  <Link href={`/configuracoes/auditoria${qs({ pg: page - 1 === 1 ? "" : String(page - 1) })}`} className="btn btn-sm btn-outline" data-page-prev>Anterior<LinkPending /></Link>
                ) : (
                  <span className="btn btn-sm btn-outline pointer-events-none text-faint">Anterior</span>
                )}
                <span className="text-faint">Página {page} de {pageCount}</span>
                {page < pageCount ? (
                  <Link href={`/configuracoes/auditoria${qs({ pg: String(page + 1) })}`} className="btn btn-sm btn-outline" data-page-next>Próxima<LinkPending /></Link>
                ) : (
                  <span className="btn btn-sm btn-outline pointer-events-none text-faint">Próxima</span>
                )}
              </div>
            </nav>
          ) : null}
        </div>
      )}
    </div>
  );
}
