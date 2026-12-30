import Link from "next/link";
import FilterLink from "@/components/relatorios/FilterLink";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics as clinicsTable } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { recordRecent, conversionFunnel } from "@/lib/reports-server";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { listPipelines, getDefaultPipeline } from "@/lib/pipelines-server";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { colorDot } from "@/lib/pipelines";
import { listTags } from "@/lib/tags";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Funil de conversão" };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);

type SP = { range?: string; clinic?: string; pipeline?: string; tag?: string; cf?: string };

export default async function ComercialReportPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "crm.view");
  await recordRecent(user, "comercial-funil");
  const { range: rangeP, clinic: clinicP, pipeline: pipelineP, tag: tagP, cf: cfP } = await searchParams;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, partial } = rangeToDates(range);

  // Clínica: nível empresa pode filtrar; usuário preso à clínica segue o vínculo.
  const clinicFilter = user.clinicId ? null : clinicP || null;

  // Funil: o selecionado, senão o padrão da empresa. O relatório reflete as etapas
  // que a própria clínica montou (§6.1/§6.7), não um enum fixo.
  const pipes = await listPipelines(user);
  const def = await getDefaultPipeline(user);
  const selected = (pipelineP && pipes.find((p) => p.id === pipelineP)) || def || pipes[0] || null;

  // Etiqueta (§6.6): filtro opcional por etiqueta do contato.
  const tagCatalog = await listTags(user);
  const tagFilter = (tagP && tagCatalog.find((t) => t.id === tagP)?.id) || null;

  // Campo personalizado do contato (§6.7): quebra opcional do funil por um campo.
  const cfFields = await listFieldDefs(user, { entity: "contact", activeOnly: true });
  const cfField = (cfP && cfFields.find((f) => f.key === cfP)) || null;
  const cfKey = cfField?.key ?? null;

  if (!selected) {
    return (
      <div>
        <PageHeader backHref="/relatorios" backLabel="Relatórios" title="Funil de conversão" subtitle="Como os leads viram pacientes." />
        <div className="card p-6 text-sm text-faint">Nenhum funil configurado ainda.</div>
      </div>
    );
  }

  const { rows, total, won, lost, bySource, byCampaign, lostByReason, byCustomField } = await conversionFunnel(user, {
    pipelineId: selected.id,
    isDefault: !!selected.isDefault,
    start,
    clinicFilter,
    tagId: tagFilter,
    customFieldKey: cfKey,
  });

  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));
  const maxCount = Math.max(1, ...rows.map((r) => r.count));

  // Monta um link do relatório preservando todos os filtros ativos, trocando só os
  // campos passados em `over` (null limpa o filtro).
  const qp = (over: Partial<{ range: string; clinic: string | null; pipeline: string | null; tag: string | null; cf: string | null }> = {}, base = "/relatorios/comercial"): string => {
    const v = { range, clinic: clinicFilter, pipeline: selected.id, tag: tagFilter, cf: cfKey, ...over };
    const p = new URLSearchParams();
    if (v.range) p.set("range", v.range);
    if (v.clinic) p.set("clinic", v.clinic);
    if (v.pipeline) p.set("pipeline", v.pipeline);
    if (v.tag) p.set("tag", v.tag);
    if (v.cf) p.set("cf", v.cf);
    const s = p.toString();
    return s ? `${base}?${s}` : base;
  };

  return (
    <div>
      <PageHeader backHref="/relatorios" backLabel="Relatórios" title="Funil de conversão" subtitle="Como os leads viram pacientes. Cada contato conta uma vez, pela etapa atual do funil.">
        <div className="flex items-center gap-2">
          <a href={qp({}, "/relatorios/comercial/export")} className="btn btn-sm btn-outline">Exportar CSV</a>
          <a href={qp({}, "/relatorios/comercial/pdf")} className="btn btn-sm btn-outline">Exportar PDF</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {/* Funil (escolhe qual funil medir, quando há mais de um) */}
      {pipes.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-faint">Funil:</span>
          {pipes.map((p) => (
            <FilterLink
              key={p.id}
              href={qp({ pipeline: p.id })}
              data-pipeline-key={p.id}
              active={selected.id === p.id}
            >
              {p.name}
            </FilterLink>
          ))}
        </div>
      )}

      {/* Período + clínica (carregados da home; ajustáveis aqui) */}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-faint">Período:</span>
        {["7d", "30d", "90d", "mtd", "ytd", "all"].map((k) => (
          <FilterLink key={k} href={qp({ range: k })} active={range === k}>{rangeLabel(k)}</FilterLink>
        ))}
        {!user.clinicId && clinicList.length > 0 && (
          <>
            <span className="ml-2 text-faint">Clínica:</span>
            <FilterLink href={qp({ clinic: null })} active={!clinicFilter}>Todas</FilterLink>
            {clinicList.map((c) => (
              <FilterLink key={c.id} href={qp({ clinic: c.id })} active={clinicFilter === c.id}>{c.name}</FilterLink>
            ))}
          </>
        )}
      </div>

      {/* Etiqueta (§6.6): filtra o funil pelos contatos com a etiqueta */}
      {tagCatalog.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-faint">Etiqueta:</span>
          <FilterLink href={qp({ tag: null })} data-tag-filter="" active={!tagFilter}>Todas</FilterLink>
          {tagCatalog.map((t) => (
            <FilterLink key={t.id} href={qp({ tag: t.id })} data-tag-filter={t.id} active={tagFilter === t.id}>{t.name}</FilterLink>
          ))}
        </div>
      )}

      {/* Campo personalizado (§6.7): quebra o funil por um campo do contato */}
      {cfFields.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="text-faint">Quebrar por campo:</span>
          <FilterLink href={qp({ cf: null })} data-cf-filter="" active={!cfKey}>Nenhum</FilterLink>
          {cfFields.map((f) => (
            <FilterLink key={f.key} href={qp({ cf: f.key })} data-cf-filter={f.key} active={cfKey === f.key}>{f.label}</FilterLink>
          ))}
        </div>
      )}

      {/* Nota de honestidade: o que conta, de quando até quando */}
      <p className="mb-4 text-xs text-faint">
        Funil <span className="font-medium text-ink">{selected.name}</span> · {rangeLabel(range)}
        {tagFilter && <span> · etiqueta <span className="font-medium text-ink">{tagCatalog.find((t) => t.id === tagFilter)?.name}</span></span>}
        {" · fuso de Brasília · contatos criados no período, pela etapa atual."}
        {partial && <span className="ml-1 badge badge-warn">período em curso (parcial)</span>}
      </p>

      {/* Destaques */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Contatos no período" value={total} />
        <Stat label="Ganhos" value={won} />
        <Stat label="Perdas" value={lost} />
        <Stat label="Conversão (ganho)" value={`${pct(won, total)}%`} />
      </div>

      {/* Funil por etapa */}
      <div className="card mt-5 p-5">
        <h2 className="text-sm font-medium">Por etapa</h2>
        <p className="mt-1 text-xs text-faint">Quantos contatos estão em cada etapa do funil, e a participação no total.{selected.isDefault ? " Clique para ver os contatos na etapa." : ""}</p>
        {rows.length === 0 ? (
          <p className="mt-3 text-xs text-faint">Este funil ainda não tem etapas ativas.</p>
        ) : (
          <ul className="mt-4 space-y-3" data-funnel>
            {rows.map((st) => (
              <li key={st.key} data-stage-key={st.key}>
                <div className="flex items-center justify-between text-sm">
                  {selected.isDefault ? (
                    <Link href={`/pacientes?stage=${st.key}`} className="group inline-flex items-center">
                      <span className="link group-hover:decoration-brand">{st.label}</span>
                      {st.kind === "won" && <span className="badge badge-success ml-2">ganho</span>}
                      {st.kind === "lost" && <span className="badge badge-danger ml-2">perda</span>}
                    </Link>
                  ) : (
                    // A lista de pacientes só filtra por etapa do funil PADRÃO; para um
                    // funil não-padrão, /pacientes?stage= cairia numa lista SEM filtro
                    // (etapa ignorada silenciosamente). Então o rótulo não vira link.
                    <span className="inline-flex items-center" data-stage-nolink={st.key}>
                      <span className="text-ink">{st.label}</span>
                      {st.kind === "won" && <span className="badge badge-success ml-2">ganho</span>}
                      {st.kind === "lost" && <span className="badge badge-danger ml-2">perda</span>}
                    </span>
                  )}
                  <span className="tabular-nums">
                    <span className="font-semibold" data-stage-count>{st.count}</span>
                    <span className="ml-2 text-xs text-faint">{pct(st.count, total)}% do total</span>
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-2">
                  {/* count>0 garante uma faixa minima visivel: uma etapa com 1 de
                      um maximo de 100 renderizaria ~1% e pareceria vazia (mesma
                      regra das barras do painel). */}
                  <div className={`h-full rounded-full ${colorDot(st.color)}`} style={{ width: `${st.count > 0 ? Math.max(6, pct(st.count, maxCount)) : 0}%` }} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Ganhos e perdas (§6.2) — só quando o funil tem etapa de perda/ganho */}
      {(won > 0 || lost > 0 || lostByReason.length > 0) && (
        <div className="card mt-4 p-5" data-loss-win>
          <h2 className="text-sm font-medium">Ganhos e perdas</h2>
          <p className="mt-1 text-xs text-faint">Contatos fechados no período, pelo tipo da etapa. As perdas aparecem pelo motivo informado quando o contato foi movido para uma etapa de perda.</p>
          <div className="mt-3 flex flex-wrap gap-6 text-sm">
            <span>Ganhos: <span className="font-semibold tabular-nums text-success">{won}</span></span>
            <span>Perdas: <span className="font-semibold tabular-nums text-danger">{lost}</span></span>
            <span className="text-muted">Taxa de ganho sobre fechados: <span className="font-semibold tabular-nums">{pct(won, won + lost)}%</span></span>
          </div>
          <h3 className="mt-4 text-xs font-medium text-muted">Perdas por motivo</h3>
          {lostByReason.length === 0 ? (
            <p className="mt-1 text-xs text-faint">Nenhuma perda registrada no período.</p>
          ) : (
            <table className="mt-2 w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-faint">
                  <th className="pb-1 font-medium">Motivo</th>
                  <th className="pb-1 text-right font-medium">Contatos</th>
                  <th className="pb-1 text-right font-medium">Participação</th>
                </tr>
              </thead>
              <tbody data-loss-reasons className="stagger">
                {lostByReason.map(([reason, n]) => (
                  <tr key={reason} className="border-t border-line">
                    <td className="py-1.5">{reason}</td>
                    <td className="py-1.5 text-right tabular-nums">{n}</td>
                    <td className="py-1.5 text-right tabular-nums text-muted">{pct(n, lost)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Quebra por campo personalizado (§6.7) */}
      {cfField && (
        <div className="card mt-4 p-5" data-cf-breakdown>
          <h2 className="text-sm font-medium">Contatos por {cfField.label}</h2>
          <p className="mt-1 text-xs text-faint">Quebra dos contatos do período pelo valor do campo personalizado.</p>
          {byCustomField.length === 0 ? (
            <p className="mt-2 text-xs text-faint">Nenhum contato no período.</p>
          ) : (
            <table className="mt-3 w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-faint">
                  <th className="pb-1 font-medium">{cfField.label}</th>
                  <th className="pb-1 text-right font-medium">Contatos</th>
                  <th className="pb-1 text-right font-medium">Participação</th>
                </tr>
              </thead>
              <tbody data-cf-rows className="stagger">
                {byCustomField.map(([val, n]) => (
                  <tr key={val} className="border-t border-line">
                    <td className="py-1.5">{val}</td>
                    <td className="py-1.5 text-right tabular-nums">{n}</td>
                    <td className="py-1.5 text-right tabular-nums text-muted">{pct(n, total)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {/* Leads por origem */}
      <div className="card mt-4 p-5">
        <h2 className="text-sm font-medium">Leads por origem</h2>
        {bySource.length === 0 ? (
          <p className="mt-2 text-xs text-faint">Nenhum contato no período.</p>
        ) : (
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="pb-1 font-medium">Origem</th>
                <th className="pb-1 text-right font-medium">Contatos</th>
                <th className="pb-1 text-right font-medium">Participação</th>
              </tr>
            </thead>
            <tbody className="stagger">
              {bySource.map(([src, n]) => (
                <tr key={src} className="border-t border-line">
                  <td className="py-1.5">{src}</td>
                  <td className="py-1.5 text-right tabular-nums">{n}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted">{pct(n, total)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Leads por campanha (spec 2 "campaign") — só quando há campanhas rastreadas */}
      {byCampaign.length > 0 && (
        <div className="card mt-4 p-5">
          <h2 className="text-sm font-medium">Leads por campanha</h2>
          <p className="mt-1 text-xs text-faint">Contatos cujo link de origem trouxe uma campanha (utm_campaign).</p>
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="pb-1 font-medium">Campanha</th>
                <th className="pb-1 text-right font-medium">Contatos</th>
                <th className="pb-1 text-right font-medium">Participação</th>
              </tr>
            </thead>
            <tbody className="stagger">
              {byCampaign.map(([camp, n]) => (
                <tr key={camp} className="border-t border-line">
                  <td className="py-1.5">{camp}</td>
                  <td className="py-1.5 text-right tabular-nums">{n}</td>
                  <td className="py-1.5 text-right tabular-nums text-muted">{pct(n, total)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Link href="/pacientes" className="mt-4 inline-flex items-center gap-1 text-sm link">
        Ver a lista completa de contatos <IconArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-faint">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}
