import Link from "next/link";
import FilterLink from "@/components/relatorios/FilterLink";
import LinkPending from "@/components/ui/LinkPending";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { listPipelines, getDefaultPipeline, listStages } from "@/lib/pipelines-server";
import { colorDot } from "@/lib/pipelines";
import { listTags, tagsForPatients, patientIdsWithTag } from "@/lib/tags";
import PageHeader from "@/components/PageHeader";
import FunilBoard from "@/components/funil/FunilBoard";
import { IconFunnel } from "@/components/icons";

export default async function FunilPage({ searchParams }: { searchParams: Promise<{ p?: string; tag?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "crm.view");
  const sp = await searchParams;

  const pipes = await listPipelines(user);
  const def = await getDefaultPipeline(user);
  const selected = (sp.p && pipes.find((p) => p.id === sp.p)) || def || pipes[0] || null;

  const stageDefs = selected ? await listStages(user, selected.id, { activeOnly: true }) : [];
  const stages = stageDefs.map((s) => ({ key: s.key, label: s.label, dot: colorDot(s.color) }));

  const tagCatalog = await listTags(user);
  const activeTag = sp.tag && tagCatalog.some((t) => t.id === sp.tag) ? sp.tag : "";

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
    .where(and(tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt), pipeCond, tagCond))
    .orderBy(asc(patients.sortOrder), asc(patients.name));

  // Etiquetas de cada cartão (visíveis no funil, spec 14.4).
  const tagMap = await tagsForPatients(user, rawList.map((r) => r.id));
  const list = rawList.map((r) => ({ ...r, tags: tagMap[r.id] ?? [] }));

  const qp = (extra: Record<string, string>) => {
    const params = new URLSearchParams();
    if (selected && pipes.length > 1) params.set("p", selected.id);
    for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
    const s = params.toString();
    return s ? `/funil?${s}` : "/funil";
  };

  return (
    <div>
      <PageHeader
        Icon={IconFunnel}
        iconColor="#c026d3"
        title="Funil de pacientes"
        subtitle="Arraste os cartões entre as etapas ou reordene dentro da coluna por prioridade."
      />

      {pipes.length > 1 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="opacity-50">Funil:</span>
          {pipes.map((p) => (
            <FilterLink key={p.id} href={`/funil?p=${p.id}`} active={selected?.id === p.id} className={`rounded px-2.5 py-1 font-medium ${selected?.id === p.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>
              {p.name}
            </FilterLink>
          ))}
        </div>
      )}

      {tagCatalog.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs" data-tag-filter>
          <span className="opacity-50">Etiqueta:</span>
          <FilterLink href={qp({})} active={!activeTag} className={`rounded px-2.5 py-1 font-medium ${!activeTag ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>Todas</FilterLink>
          {tagCatalog.map((t) => (
            <Link key={t.id} href={qp({ tag: t.id })} className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium ${activeTag === t.id ? "ring-2 ring-offset-1" : "opacity-70 hover:opacity-100"}`} style={{ backgroundColor: `${t.color}22`, color: t.color }}>
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: t.color }} /> {t.name}<LinkPending className="ml-1 inline-block h-3 w-3 align-[-1px]" />
            </Link>
          ))}
        </div>
      )}

      {stages.length === 0 ? (
        <div className="card p-6 text-sm opacity-70">Este funil ainda não tem etapas. Configure em Administração, Funis e etapas.</div>
      ) : (
        <FunilBoard initial={list} stages={stages} />
      )}
    </div>
  );
}
