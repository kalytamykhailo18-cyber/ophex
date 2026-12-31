import Link from "next/link";
import FilterLink from "@/components/relatorios/FilterLink";
import LinkPending from "@/components/ui/LinkPending";
import { and, asc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics, users } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { listPipelines, getDefaultPipeline, listStages } from "@/lib/pipelines-server";
import { colorDot } from "@/lib/pipelines";
import { listTags, tagsForPatients, patientIdsWithTag } from "@/lib/tags";
import PageHeader from "@/components/PageHeader";
import FunilBoard from "@/components/funil/FunilBoard";
import { IconFunnel, IconMessage, IconPlus } from "@/components/icons";

export const metadata = { title: "Funil de pacientes" };

export default async function FunilPage({ searchParams }: { searchParams: Promise<{ p?: string; tag?: string; owner?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "crm.view");
  const sp = await searchParams;

  const pipes = await listPipelines(user);
  const def = await getDefaultPipeline(user);
  const selected = (sp.p && pipes.find((p) => p.id === sp.p)) || def || pipes[0] || null;

  const stageDefs = selected ? await listStages(user, selected.id, { activeOnly: true }) : [];
  const stages = stageDefs.map((s) => ({ key: s.key, label: s.label, dot: colorDot(s.color), kind: s.kind }));

  const tagCatalog = await listTags(user);
  const activeTag = sp.tag && tagCatalog.some((t) => t.id === sp.tag) ? sp.tag : "";

  // Responsáveis (equipe ativa) para o filtro por dono do contato (spec 5.3).
  const staff = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(and(eq(users.companyId, user.companyId), eq(users.active, true)))
    .orderBy(asc(users.name));
  const activeOwner = sp.owner === "none" || staff.some((u) => u.id === sp.owner) ? (sp.owner as string) : "";

  // Contatos do funil selecionado. No padrão, inclui os sem funil definido.
  const pipeCond = selected
    ? selected.isDefault
      ? or(eq(patients.pipelineId, selected.id), isNull(patients.pipelineId))
      : eq(patients.pipelineId, selected.id)
    : sql`true`;

  // Filtro por etiqueta (spec 14.4): restringe aos contatos que a têm.
  let tagCond = sql`true`;
  if (activeTag) {
    const ids = await patientIdsWithTag(user, activeTag);
    tagCond = ids.length > 0 ? inArray(patients.id, ids) : sql`false`;
  }

  // Filtro por responsável (spec 5.3): "none" = sem responsável; senão um usuário.
  const ownerCond = activeOwner === "none" ? isNull(patients.ownerId) : activeOwner ? eq(patients.ownerId, activeOwner) : sql`true`;

  const rawList = await db
    .select({
      id: patients.id,
      name: patients.name,
      stage: patients.stage,
      source: patients.source,
      clinicName: clinics.name,
    })
    .from(patients)
    .innerJoin(clinics, eq(patients.clinicId, clinics.id))
    .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt), ne(patients.lgpdStatus, "anonymized"), pipeCond, tagCond, ownerCond))
    .orderBy(asc(patients.sortOrder), asc(patients.name));

  // Etiquetas de cada cartão (visíveis no funil, spec 14.4).
  const tagMap = await tagsForPatients(user, rawList.map((r) => r.id));
  const list = rawList.map((r) => ({ ...r, tags: tagMap[r.id] ?? [] }));

  // Preserva os filtros ativos (etiqueta + responsável); `extra` sobrescreve um
  // deles (string vazia o limpa), mantendo os outros.
  const qp = (extra: Record<string, string>) => {
    const params = new URLSearchParams();
    if (selected && pipes.length > 1) params.set("p", selected.id);
    const merged: Record<string, string> = { tag: activeTag, owner: activeOwner, ...extra };
    for (const [k, v] of Object.entries(merged)) if (v) params.set(k, v);
    const s = params.toString();
    return s ? `/funil?${s}` : "/funil";
  };

  return (
    <div className="stagger">
      <PageHeader
        Icon={IconFunnel}
        iconColor="#c026d3"
        title="Funil de pacientes"
        subtitle="Arraste os cartões entre as etapas ou reordene dentro da coluna por prioridade."
      />

      {pipes.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <span className="mr-0.5 text-[11px] font-semibold uppercase tracking-wide text-faint">Funil</span>
          {pipes.map((p) => (
            <FilterLink key={p.id} href={`/funil?p=${p.id}`} active={selected?.id === p.id}>
              {p.name}
            </FilterLink>
          ))}
        </div>
      )}

      {staff.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2" data-owner-filter>
          <span className="mr-0.5 text-[11px] font-semibold uppercase tracking-wide text-faint">Responsável</span>
          <FilterLink href={qp({ owner: "" })} active={!activeOwner}>Todos</FilterLink>
          <FilterLink href={qp({ owner: "none" })} active={activeOwner === "none"}>Sem responsável</FilterLink>
          {staff.map((u) => (
            <FilterLink key={u.id} href={qp({ owner: u.id })} active={activeOwner === u.id}>
              {u.name}
            </FilterLink>
          ))}
        </div>
      )}

      {tagCatalog.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2" data-tag-filter>
          <span className="mr-0.5 text-[11px] font-semibold uppercase tracking-wide text-faint">Etiqueta</span>
          <FilterLink href={qp({ tag: "" })} active={!activeTag}>Todas</FilterLink>
          {tagCatalog.map((t) => (
            <Link
              key={t.id}
              href={qp({ tag: t.id })}
              aria-current={activeTag === t.id ? "true" : undefined}
              className="group inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] font-medium shadow-[0_1px_1px_rgba(16,29,54,0.04)] transition-all duration-150 ease-out hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
              style={
                activeTag === t.id
                  ? { backgroundColor: t.color, color: "#fff", borderColor: t.color, borderWidth: 1.5, fontWeight: 600, boxShadow: `0 1px 2px ${t.color}40` }
                  : { backgroundColor: `${t.color}14`, color: t.color, borderColor: `${t.color}55` }
              }
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: activeTag === t.id ? "#fff" : t.color }} /> {t.name}<LinkPending className="h-3.5 w-3.5" />
            </Link>
          ))}
        </div>
      )}

      {stages.length === 0 ? (
        <div className="card p-6 text-sm text-muted">Este funil ainda não tem etapas. Configure em Administração, Funis e etapas.</div>
      ) : (
        <>
          {/* Filtro que esconde tudo: sem isto um funil vazio POR FILTRO fica igual
              a um funil realmente vazio, e o usuário não sabe que há um filtro
              ativo nem como limpá-lo (mesmo padrão da lista de pacientes). */}
          {list.length === 0 && (activeTag || activeOwner) ? (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm" data-funil-filter-empty>
              <span className="text-muted">Nenhum contato corresponde aos filtros atuais.</span>
              <Link href={qp({ tag: "", owner: "" })} className="btn btn-sm btn-outline">Limpar filtros</Link>
            </div>
          ) : null}
          {/* Funil genuinamente vazio (sem contatos E sem filtro ativo): um recém-
              chegado via só colunas "Vazio" sem saber como um contato entra aqui.
              Explica as duas origens automáticas (WhatsApp / agendamento online) e
              oferece o cadastro manual, sem esconder o quadro (as etapas orientam). */}
          {list.length === 0 && !activeTag && !activeOwner ? (
            <div className="empty mb-4" data-funil-empty>
              <IconFunnel className="mx-auto h-8 w-8 text-faint" />
              <p className="mt-2 text-sm font-medium text-ink">Nenhum contato no funil ainda</p>
              <p className="mx-auto mt-1 max-w-md text-xs text-faint">
                Os contatos entram aqui sozinhos quando alguém chama no WhatsApp ou agenda pela página online. Você também pode cadastrar um paciente manualmente.
              </p>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                <Link href="/pacientes" className="btn btn-sm btn-primary"><IconPlus className="h-4 w-4" /> Cadastrar paciente</Link>
                <Link href="/mensagens" className="btn btn-sm btn-outline"><IconMessage className="h-4 w-4" /> Ir para mensagens</Link>
              </div>
            </div>
          ) : null}
          <FunilBoard initial={list} stages={stages} />
        </>
      )}
    </div>
  );
}
