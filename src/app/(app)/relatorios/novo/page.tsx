import Link from "next/link";
import { db } from "@/db";
import { clinics as clinicsTable } from "@/db/schema";
import { eq } from "drizzle-orm";
import { requireUser } from "@/lib/guard";
import { rangeLabel, RANGES, rangeToDates } from "@/lib/reports";
import {
  subjectsFor, subjectByKey, metricsFor, dimByKey, canBuild, VIZ, normalizeConfig,
} from "@/lib/report-builder";
import { runReport, listSavedReports, getSavedReport } from "@/lib/report-builder-server";
import { saveReport, duplicateReport, deleteReport } from "@/lib/actions/report-builder";
import { brl } from "@/lib/format";
import PageHeader from "@/components/PageHeader";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconArrowRight } from "@/components/icons";
import type { SavedReportConfig } from "@/db/schema";
import FilterLink from "@/components/relatorios/FilterLink";
import ReportPreviewForm from "@/components/relatorios/ReportPreviewForm";

export const metadata = { title: "Construir relatório" };

type SP = { subject?: string; metric?: string; group?: string; filter?: string; range?: string; viz?: string; saved?: string };

export default async function NovoRelatorioPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  const sp = await searchParams;

  // Só papéis de gestão constroem (13.8). Os demais veem uma nota, não o construtor.
  if (!canBuild(user.role)) {
    return (
      <div className="mx-auto max-w-2xl">
        <PageHeader title="Construir relatório" subtitle="Monte um relatório próprio sem programar.">
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Voltar</Link>
        </PageHeader>
        <div className="card p-6 text-sm opacity-80">O construtor de relatórios é das funções de gestão (dono, administrador ou gerente). Você continua com todos os relatórios prontos na página de relatórios.</div>
      </div>
    );
  }

  const caps = user.capabilities;
  const subjects = subjectsFor(caps);

  // Base da configuração: um relatório salvo (se aberto) ou a URL.
  let editId: string | null = null;
  let editName = "";
  let editVisibility = "private";
  let base: Partial<SavedReportConfig> = {};
  if (sp.saved) {
    const saved = await getSavedReport(user, sp.saved);
    if (saved) {
      base = saved.config;
      if (saved.ownerId === user.id) {
        editId = saved.id;
        editName = saved.name;
        editVisibility = saved.visibility;
      }
    }
  } else {
    const [ff, fv] = (sp.filter ?? "").includes(":") ? sp.filter!.split(":") : [null, null];
    base = { subject: sp.subject, metric: sp.metric, groupBy: sp.group || null, range: sp.range, viz: sp.viz as "table" | "bar" | undefined, filterField: ff, filterValue: fv };
  }
  // Se nenhum assunto escolhido ainda, usa o primeiro permitido como ponto de partida.
  if (!base.subject && subjects.length) base.subject = subjects[0].key;

  const config = normalizeConfig(base, caps);
  const subject = config ? subjectByKey(config.subject) : undefined;

  const saved = await listSavedReports(user);
  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));

  // Prévia.
  const result = config ? await runReport(user, config) : null;
  const maxVal = result && result.rows.length ? Math.max(...result.rows.map((r) => r.value)) : 0;
  // Período em curso (mês/ano atual): o total ainda não fechou. Rotulamos como
  // parcial igual aos relatórios padrão (princípio 13.0), para um número no meio
  // do mês não passar por final.
  const partialPeriod = config ? rangeToDates(config.range).partial : false;
  const fmt = (n: number) => (result?.currency ? brl(n) : String(n));

  // Opções de filtro: pares campo:valor de todas as dimensões enum do assunto.
  const filterOpts = subject
    ? subject.dims.filter((d) => d.kind === "enum").flatMap((d) => (d.options ?? []).map((o) => ({ value: `${d.key}:${o.value}`, label: `${d.label}: ${o.label}` })))
    : [];
  const currentFilter = config?.filterField && config?.filterValue ? `${config.filterField}:${config.filterValue}` : "";
  const configJson = config ? JSON.stringify(config) : "{}";
  const exportQs = config ? `?subject=${config.subject}&metric=${encodeURIComponent(config.metric)}&group=${config.groupBy ?? ""}&filter=${encodeURIComponent(currentFilter)}&range=${config.range}&viz=${config.viz}` : "";

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Construir relatório" subtitle="Monte um relatório próprio sem programar: escolha um assunto, a métrica, como agrupar e um gráfico. Só aparecem os assuntos que o seu perfil pode ver.">
        <Link href="/relatorios" className="btn btn-sm btn-ghost">Voltar</Link>
      </PageHeader>

      {/* Assunto */}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
        <span className="opacity-50">Assunto:</span>
        {subjects.map((s) => (
          <FilterLink key={s.key} href={`/relatorios/novo?subject=${s.key}`} active={config?.subject === s.key}>{s.label}</FilterLink>
        ))}
      </div>

      {!subject || !config || !result ? (
        <div className="card p-6 text-sm opacity-70">Escolha um assunto para começar.</div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
          {/* Construtor */}
          <div className="space-y-4">
            <ReportPreviewForm action="/relatorios/novo" className="card space-y-3 p-4">
              <input type="hidden" name="subject" value={subject.key} />
              <p className="text-xs opacity-60">{subject.hint}</p>

              <label className="block text-sm">
                <span className="mb-1 block text-xs font-medium opacity-60">Métrica</span>
                <select name="metric" defaultValue={config.metric} className="input input-sm w-full">
                  {metricsFor(subject).map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </label>

              <label className="block text-sm">
                <span className="mb-1 block text-xs font-medium opacity-60">Agrupar por</span>
                <select name="group" defaultValue={config.groupBy ?? ""} className="input input-sm w-full">
                  <option value="">Sem agrupamento (total)</option>
                  {subject.dims.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
                </select>
              </label>

              <label className="block text-sm">
                <span className="mb-1 block text-xs font-medium opacity-60">Filtro</span>
                <select name="filter" defaultValue={currentFilter} className="input input-sm w-full">
                  <option value="">Sem filtro</option>
                  {filterOpts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block text-sm">
                  <span className="mb-1 block text-xs font-medium opacity-60">Período</span>
                  <select name="range" defaultValue={config.range} className="input input-sm w-full">
                    {RANGES.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                  </select>
                </label>
                <label className="block text-sm">
                  <span className="mb-1 block text-xs font-medium opacity-60">Visualização</span>
                  <select name="viz" defaultValue={config.viz} className="input input-sm w-full">
                    {VIZ.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
                  </select>
                </label>
              </div>

            </ReportPreviewForm>

            {/* Salvar */}
            <form action={saveReport} className="card space-y-3 p-4">
              <input type="hidden" name="config" value={configJson} />
              {editId && <input type="hidden" name="id" value={editId} />}
              <p className="text-xs font-medium opacity-60">{editId ? "Salvar alterações" : "Salvar este relatório"}</p>
              <input name="name" required maxLength={120} defaultValue={editName} placeholder="Nome do relatório" className="input input-sm w-full" data-report-name />
              <label className="block text-sm">
                <span className="mb-1 block text-xs font-medium opacity-60">Quem vê</span>
                <select name="visibility" defaultValue={editVisibility} className="input input-sm w-full" data-report-visibility>
                  <option value="private">Só eu</option>
                  <option value="company">A empresa (cada um vê a própria fatia)</option>
                </select>
              </label>
              <SubmitButton className="btn btn-sm btn-outline w-full" pendingLabel="Salvando...">{editId ? "Salvar alterações" : "Salvar"}</SubmitButton>
              <p className="text-[11px] opacity-50">Um relatório da empresa roda sempre no acesso de quem abre: cada pessoa vê só a fatia que pode ver.</p>
            </form>
          </div>

          {/* Prévia */}
          <div className="space-y-4">
            <div className="card p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-medium">Prévia</h2>
                  <p className="text-xs opacity-60">
                    {subject.label} · {result.metricLabel}{result.groupLabel ? ` por ${result.groupLabel.toLowerCase()}` : ""} · {rangeLabel(config.range)}
                    {partialPeriod ? <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-amber-800" data-partial-badge>período em curso (parcial)</span> : null}
                  </p>
                </div>
                <a href={`/relatorios/novo/export${exportQs}`} className="btn btn-xs btn-outline">Exportar CSV</a>
              </div>

              <div className="mt-3 rounded-lg bg-brand-50/60 p-3">
                <p className="text-xs opacity-60">Total no período{partialPeriod ? " (parcial, ainda em curso)" : ""}</p>
                <p className="text-2xl font-semibold tabular-nums">{fmt(result.total)}</p>
              </div>

              {result.groupLabel && result.rows.length > 0 && (
                config.viz === "bar" ? (
                  <ul className="mt-4 space-y-2">
                    {result.rows.map((r) => (
                      <li key={r.key}>
                        <div className="flex items-center justify-between text-sm"><span>{r.label}</span><span className="tabular-nums font-medium">{fmt(r.value)}</span></div>
                        <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-black/5"><div className="h-full rounded-full bg-brand" style={{ width: `${maxVal > 0 ? Math.round((r.value / maxVal) * 100) : 0}%` }} /></div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <table className="mt-4 w-full text-sm">
                    <thead><tr className="text-left text-xs opacity-60"><th className="pb-1 font-medium">{result.groupLabel}</th><th className="pb-1 text-right font-medium">{result.metricLabel}</th></tr></thead>
                    <tbody className="stagger">
                      {result.rows.map((r) => (
                        <tr key={r.key} className="border-t border-black/5"><td className="py-1.5">{r.label}</td><td className="py-1.5 text-right tabular-nums">{fmt(r.value)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                )
              )}
              {result.groupLabel && result.rows.length === 0 && <p className="mt-4 text-xs opacity-50">Sem dados no período para este recorte.</p>}
            </div>

            <div className="card border-dashed p-4 text-xs opacity-70">
              <p>Primeira versão do construtor: uma métrica, um agrupamento e um filtro por vez, em tabela ou barras. Vários cruzamentos, linha e funil, e o detalhamento linha a linha entram nas próximas versões.</p>
              <p className="mt-2">O envio agendado por e-mail fica na central de agendamentos e exportações (em preparação).</p>
            </div>
          </div>
        </div>
      )}

      {/* Relatórios salvos */}
      <section className="mt-8">
        <h2 className="mb-2 text-sm font-semibold">Relatórios salvos</h2>
        {saved.length === 0 ? (
          <p className="text-sm opacity-60">Você ainda não salvou relatórios. Monte um acima e salve.</p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {saved.map((r) => {
              const subj = subjectByKey(r.subject);
              const mine = r.ownerId === user.id;
              return (
                <div key={r.id} className="card flex flex-col gap-2 p-4">
                  <div>
                    <p className="text-sm font-semibold">{r.name}</p>
                    <p className="mt-0.5 text-xs opacity-60">{subj?.label ?? r.subject} · {r.visibility === "company" ? "empresa" : "privado"}{!mine ? " · compartilhado" : ""}</p>
                  </div>
                  <div className="mt-auto flex flex-wrap items-center gap-2">
                    <Link href={`/relatorios/novo?saved=${r.id}`} className="btn btn-xs btn-outline">Abrir <IconArrowRight className="h-3.5 w-3.5" /></Link>
                    <form action={duplicateReport}><input type="hidden" name="id" value={r.id} /><SubmitButton className="btn btn-xs btn-ghost" pendingLabel="Duplicando...">Duplicar</SubmitButton></form>
                    {mine && (
                      <ConfirmFormButton
                        action={deleteReport}
                        fields={{ id: r.id }}
                        triggerLabel="Apagar"
                        triggerClassName="btn btn-xs btn-ghost text-red-700"
                        title="Apagar este relatório salvo?"
                        description={<>O relatório <strong>{r.name}</strong> será removido. Esta ação não pode ser desfeita.</>}
                        confirmLabel="Apagar relatório"
                      />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
