import Link from "next/link";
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
        <PageHeader title="Funil de conversão" subtitle="Como os leads viram pacientes." />
        <div className="card p-6 text-sm opacity-60">Nenhum funil configurado ainda.</div>
      </div>
    );
  }

  const { rows, total, won, lost, bySource, lostByReason, byCustomField } = await conversionFunnel(user, {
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
      <PageHeader title="Funil de conversão" subtitle="Como os leads viram pacientes. Cada contato conta uma vez, pela etapa atual do funil.">
        <div className="flex items-center gap-2">
          <a href={qp({}, "/relatorios/comercial/export")} className="btn btn-sm btn-outline">Exportar CSV</a>
          <a href={qp({}, "/relatorios/comercial/pdf")} className="btn btn-sm btn-outline">Exportar PDF</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {/* Funil (escolhe qual funil medir, quando há mais de um) */}
      {pipes.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="opacity-50">Funil:</span>
          {pipes.map((p) => (
            <Link
              key={p.id}
              href={qp({ pipeline: p.id })}
              data-pipeline-key={p.id}
              className={`rounded px-2 py-0.5 ${selected.id === p.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}
            >
              {p.name}
            </Link>
          ))}
        </div>
      )}

      {/* Período + clínica (carregados da home; ajustáveis aqui) */}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="opacity-50">Período:</span>
        {["7d", "30d", "90d", "mtd", "ytd", "all"].map((k) => (
          <Link key={k} href={qp({ range: k })} className={`rounded px-2 py-0.5 ${range === k ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{rangeLabel(k)}</Link>
        ))}
        {!user.clinicId && clinicList.length > 0 && (
          <>
            <span className="ml-2 opacity-50">Clínica:</span>
            <Link href={qp({ clinic: null })} className={`rounded px-2 py-0.5 ${!clinicFilter ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>Todas</Link>
            {clinicList.map((c) => (
              <Link key={c.id} href={qp({ clinic: c.id })} className={`rounded px-2 py-0.5 ${clinicFilter === c.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{c.name}</Link>
            ))}
          </>
        )}
      </div>

      {/* Etiqueta (§6.6): filtra o funil pelos contatos com a etiqueta */}
      {tagCatalog.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
          <span className="opacity-50">Etiqueta:</span>
          <Link href={qp({ tag: null })} data-tag-filter="" className={`rounded px-2 py-0.5 ${!tagFilter ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>Todas</Link>
          {tagCatalog.map((t) => (
            <Link key={t.id} href={qp({ tag: t.id })} data-tag-filter={t.id} className={`rounded px-2 py-0.5 ${tagFilter === t.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{t.name}</Link>
          ))}
        </div>
      )}

      {/* Campo personalizado (§6.7): quebra o funil por um campo do contato */}
      {cfFields.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
          <span className="opacity-50">Quebrar por campo:</span>
          <Link href={qp({ cf: null })} data-cf-filter="" className={`rounded px-2 py-0.5 ${!cfKey ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>Nenhum</Link>
          {cfFields.map((f) => (
            <Link key={f.key} href={qp({ cf: f.key })} data-cf-filter={f.key} className={`rounded px-2 py-0.5 ${cfKey === f.key ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{f.label}</Link>
          ))}
        </div>
      )}

      {/* Nota de honestidade: o que conta, de quando até quando */}
      <p className="mb-4 text-xs opacity-60">
        Funil <span className="font-medium opacity-100">{selected.name}</span> · {rangeLabel(range)}
        {tagFilter && <span> · etiqueta <span className="font-medium opacity-100">{tagCatalog.find((t) => t.id === tagFilter)?.name}</span></span>}
        {" · fuso de Brasília · contatos criados no período, pela etapa atual."}
        {partial && <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-amber-800">período em curso (parcial)</span>}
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
        <p className="mt-1 text-xs opacity-60">Quantos contatos estão em cada etapa do funil, e a participação no total. Clique para ver os contatos na etapa.</p>
        {rows.length === 0 ? (
          <p className="mt-3 text-xs opacity-60">Este funil ainda não tem etapas ativas.</p>
        ) : (
          <ul className="mt-4 space-y-3" data-funnel>
            {rows.map((st) => (
              <li key={st.key} data-stage-key={st.key}>
                <div className="flex items-center justify-between text-sm">
                  <Link href={`/pacientes?stage=${st.key}`} className="hover:underline">
                    {st.label}
                    {st.kind === "won" && <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-800">ganho</span>}
                    {st.kind === "lost" && <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] text-rose-800">perda</span>}
                  </Link>
                  <span className="tabular-nums">
                    <span className="font-semibold" data-stage-count>{st.count}</span>
                    <span className="ml-2 text-xs opacity-60">{pct(st.count, total)}% do total</span>
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-black/5">
                  <div className={`h-full rounded-full ${colorDot(st.color)}`} style={{ width: `${pct(st.count, maxCount)}%` }} />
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
          <p className="mt-1 text-xs opacity-60">Contatos fechados no período, pelo tipo da etapa. As perdas aparecem pelo motivo informado quando o contato foi movido para uma etapa de perda.</p>
          <div className="mt-3 flex flex-wrap gap-6 text-sm">
            <span>Ganhos: <span className="font-semibold tabular-nums text-emerald-700">{won}</span></span>
            <span>Perdas: <span className="font-semibold tabular-nums text-rose-700">{lost}</span></span>
            <span className="opacity-70">Taxa de ganho sobre fechados: <span className="font-semibold tabular-nums">{pct(won, won + lost)}%</span></span>
          </div>
          <h3 className="mt-4 text-xs font-medium opacity-70">Perdas por motivo</h3>
          {lostByReason.length === 0 ? (
            <p className="mt-1 text-xs opacity-60">Nenhuma perda registrada no período.</p>
          ) : (
            <table className="mt-2 w-full text-sm">
              <thead>
                <tr className="text-left text-xs opacity-60">
                  <th className="pb-1 font-medium">Motivo</th>
                  <th className="pb-1 text-right font-medium">Contatos</th>
                  <th className="pb-1 text-right font-medium">Participação</th>
                </tr>
              </thead>
              <tbody data-loss-reasons>
                {lostByReason.map(([reason, n]) => (
                  <tr key={reason} className="border-t border-black/5">
                    <td className="py-1.5">{reason}</td>
                    <td className="py-1.5 text-right tabular-nums">{n}</td>
                    <td className="py-1.5 text-right tabular-nums opacity-70">{pct(n, lost)}%</td>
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
          <p className="mt-1 text-xs opacity-60">Quebra dos contatos do período pelo valor do campo personalizado.</p>
          {byCustomField.length === 0 ? (
            <p className="mt-2 text-xs opacity-60">Nenhum contato no período.</p>
          ) : (
            <table className="mt-3 w-full text-sm">
              <thead>
                <tr className="text-left text-xs opacity-60">
                  <th className="pb-1 font-medium">{cfField.label}</th>
                  <th className="pb-1 text-right font-medium">Contatos</th>
                  <th className="pb-1 text-right font-medium">Participação</th>
                </tr>
              </thead>
              <tbody data-cf-rows>
                {byCustomField.map(([val, n]) => (
                  <tr key={val} className="border-t border-black/5">
                    <td className="py-1.5">{val}</td>
                    <td className="py-1.5 text-right tabular-nums">{n}</td>
                    <td className="py-1.5 text-right tabular-nums opacity-70">{pct(n, total)}%</td>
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
          <p className="mt-2 text-xs opacity-60">Nenhum contato no período.</p>
        ) : (
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="text-left text-xs opacity-60">
                <th className="pb-1 font-medium">Origem</th>
                <th className="pb-1 text-right font-medium">Contatos</th>
                <th className="pb-1 text-right font-medium">Participação</th>
              </tr>
            </thead>
            <tbody>
              {bySource.map(([src, n]) => (
                <tr key={src} className="border-t border-black/5">
                  <td className="py-1.5">{src}</td>
                  <td className="py-1.5 text-right tabular-nums">{n}</td>
                  <td className="py-1.5 text-right tabular-nums opacity-70">{pct(n, total)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <Link href="/pacientes" className="mt-4 inline-flex items-center gap-1 text-sm text-brand hover:underline">
        Ver a lista completa de contatos <IconArrowRight className="h-4 w-4" />
      </Link>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="card p-4">
      <p className="text-xs opacity-60">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}
