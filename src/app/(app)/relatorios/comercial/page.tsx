import Link from "next/link";
import { and, eq, gte, isNull, lt } from "drizzle-orm";
import { db } from "@/db";
import { patients, clinics as clinicsTable } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { recordRecent } from "@/lib/reports-server";
import { rangeToDates, rangeLabel, isRange, reportHref } from "@/lib/reports";
import { STAGE_ORDER, stageLabel, stageBar, type Stage } from "@/lib/stages";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Funil de conversão" };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);

type SP = { range?: string; clinic?: string };

export default async function ComercialReportPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "crm.view");
  await recordRecent(user, "comercial-funil");
  const { range: rangeP, clinic: clinicP } = await searchParams;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, partial } = rangeToDates(range);

  // Clínica: nível empresa pode filtrar; usuário preso à clínica segue o vínculo.
  const clinicFilter = user.clinicId ? null : clinicP || null;
  const conds = [tenantFilter(user, patients.companyId, patients.clinicId), isNull(patients.archivedAt)];
  if (clinicFilter) conds.push(eq(patients.clinicId, clinicFilter));
  const periodConds = start ? [...conds, gte(patients.createdAt, start)] : conds;

  const rows = await db
    .select({ stage: patients.stage, source: patients.source })
    .from(patients)
    .where(and(...periodConds));

  // Comparação com o período anterior de mesmo tamanho (só contagem de entradas).
  let prevTotal: number | null = null;
  if (start) {
    const span = Date.now() - start.getTime();
    const prevStart = new Date(start.getTime() - span);
    const prevRows = await db
      .select({ id: patients.id })
      .from(patients)
      .where(and(...conds, gte(patients.createdAt, prevStart), lt(patients.createdAt, start)));
    prevTotal = prevRows.length;
  }

  const total = rows.length;
  const byStage: Record<Stage, number> = { lead: 0, contacted: 0, scheduled: 0, attended: 0, follow_up: 0 };
  const bySource = new Map<string, number>();
  for (const r of rows) {
    byStage[r.stage as Stage] = (byStage[r.stage as Stage] ?? 0) + 1;
    const src = (r.source && r.source.trim()) || "Sem origem";
    bySource.set(src, (bySource.get(src) ?? 0) + 1);
  }
  // Funil cumulativo: alcançou a etapa X = está em X ou adiante (progressão só avança).
  const reached = STAGE_ORDER.map((_, i) => STAGE_ORDER.slice(i).reduce((s, st) => s + byStage[st], 0));
  const sources = [...bySource.entries()].sort((a, b) => b[1] - a[1]);

  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));
  const delta = prevTotal != null ? total - prevTotal : null;

  return (
    <div>
      <PageHeader title="Funil de conversão" subtitle="Como os leads viram pacientes. Cada contato conta uma vez, pela etapa atual.">
        <div className="flex items-center gap-2">
          <a href={`/relatorios/comercial/export${buildQs({ range, clinic: clinicFilter })}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {/* Período + clínica (carregados da home; ajustáveis aqui) */}
      <div className="mb-4 flex flex-wrap items-center gap-2 text-xs">
        <span className="opacity-50">Período:</span>
        {["7d", "30d", "90d", "mtd", "ytd", "all"].map((k) => (
          <Link key={k} href={reportHref("/relatorios/comercial", k, clinicFilter)} className={`rounded px-2 py-0.5 ${range === k ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{rangeLabel(k)}</Link>
        ))}
        {!user.clinicId && clinicList.length > 0 && (
          <>
            <span className="ml-2 opacity-50">Clínica:</span>
            <Link href={reportHref("/relatorios/comercial", range, null)} className={`rounded px-2 py-0.5 ${!clinicFilter ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>Todas</Link>
            {clinicList.map((c) => (
              <Link key={c.id} href={reportHref("/relatorios/comercial", range, c.id)} className={`rounded px-2 py-0.5 ${clinicFilter === c.id ? "bg-brand-50 text-brand" : "opacity-60 hover:opacity-100"}`}>{c.name}</Link>
            ))}
          </>
        )}
      </div>

      {/* Nota de honestidade: o que conta, de quando até quando */}
      <p className="mb-4 text-xs opacity-60">
        {rangeLabel(range)} · fuso de Brasília · contatos criados no período, pela etapa atual.
        {partial && <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 text-amber-800">período em curso (parcial)</span>}
      </p>

      {/* Destaques */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Contatos no período" value={total} />
        <Stat label="Agendaram ou além" value={reached[STAGE_ORDER.indexOf("scheduled")]} />
        <Stat label="Atendidos" value={byStage.attended + byStage.follow_up} />
        <Stat label="Conversão lead → atendido" value={`${pct(reached[STAGE_ORDER.indexOf("attended")], reached[0])}%`} />
      </div>
      {delta != null && (
        <p className="mt-2 text-xs opacity-70">vs. período anterior: {delta >= 0 ? "+" : ""}{delta} contato(s) ({prevTotal} antes).</p>
      )}

      {/* Funil */}
      <div className="card mt-5 p-5">
        <h2 className="text-sm font-medium">Funil por etapa</h2>
        <p className="mt-1 text-xs opacity-60">Alcançou a etapa (está nela ou adiante) e a conversão para a próxima. Clique para ver os contatos na etapa.</p>
        <ul className="mt-4 space-y-3">
          {STAGE_ORDER.map((st, i) => {
            const reach = reached[i];
            const conv = i < STAGE_ORDER.length - 1 ? pct(reached[i + 1], reach) : null;
            const width = pct(reach, reached[0] || 1);
            return (
              <li key={st}>
                <div className="flex items-center justify-between text-sm">
                  <Link href={`/pacientes?stage=${st}`} className="hover:underline">{stageLabel[st]}</Link>
                  <span className="tabular-nums">
                    <span className="font-semibold">{reach}</span>
                    {conv != null && <span className="ml-2 text-xs opacity-60">→ {conv}% segue</span>}
                  </span>
                </div>
                <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-black/5">
                  <div className={`h-full rounded-full ${stageBar[st]}`} style={{ width: `${width}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {/* Leads por origem */}
      <div className="card mt-4 p-5">
        <h2 className="text-sm font-medium">Leads por origem</h2>
        {sources.length === 0 ? (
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
              {sources.map(([src, n]) => (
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

function buildQs(o: { range: string; clinic: string | null }): string {
  const p = new URLSearchParams();
  if (o.range) p.set("range", o.range);
  if (o.clinic) p.set("clinic", o.clinic);
  const s = p.toString();
  return s ? `?${s}` : "";
}
