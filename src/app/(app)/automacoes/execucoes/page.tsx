import Link from "next/link";
import { and, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { automationRuns, automations } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { runStatusLabel, runStatusBadge, triggerLabel } from "@/lib/automations";
import {
  RUN_STATUS_FILTERS,
  DATE_RANGES,
  rangeSince,
  isRunStatus,
  failCodeLabel,
  failCodeFix,
  detectSurge,
} from "@/lib/automation-runs";
import PageHeader from "@/components/PageHeader";
import { IconClock, IconArrowRight, IconActivity } from "@/components/icons";
import FilterLink from "@/components/relatorios/FilterLink";

export const metadata = { title: "Execuções de automações" };
const fmtWhen = (d: Date | string) => new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

type SP = { automation?: string; status?: string; range?: string };

export default async function ExecucoesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  const { automation: autoId, status: statusP, range: rangeP } = await searchParams;

  // Opções do filtro por automação (todas da empresa).
  const autos = await db
    .select({ id: automations.id, name: automations.name })
    .from(automations)
    .where(eq(automations.companyId, user.companyId))
    .orderBy(desc(automations.updatedAt));
  const autoName = autoId ? autos.find((a) => a.id === autoId)?.name : undefined;

  // Surto de falhas (empresa inteira, 24h) — destacado no topo.
  const recent = await db
    .select({ status: automationRuns.status, failCode: automationRuns.failCode, createdAt: automationRuns.createdAt })
    .from(automationRuns)
    .where(and(eq(automationRuns.companyId, user.companyId), gte(automationRuns.createdAt, new Date(Date.now() - 24 * 3600 * 1000))));
  const surge = detectSurge(recent);

  // Lista filtrada.
  const conds = [eq(automationRuns.companyId, user.companyId)];
  if (autoId) conds.push(eq(automationRuns.automationId, autoId));
  if (isRunStatus(statusP)) conds.push(eq(automationRuns.status, statusP));
  const since = rangeSince(rangeP);
  if (since) conds.push(gte(automationRuns.createdAt, since));

  const runs = await db
    .select({
      id: automationRuns.id,
      automationId: automationRuns.automationId,
      automationName: automations.name,
      contactLabel: automationRuns.contactLabel,
      trigger: automationRuns.trigger,
      status: automationRuns.status,
      failCode: automationRuns.failCode,
      reason: automationRuns.reason,
      position: automationRuns.position,
      escalated: automationRuns.escalated,
      createdAt: automationRuns.createdAt,
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(...conds))
    .orderBy(desc(automationRuns.createdAt))
    .limit(200);

  const buildQs = (over: Partial<SP>) => {
    const p = new URLSearchParams();
    const merged: SP = { automation: autoId, status: statusP, range: rangeP, ...over };
    if (merged.automation) p.set("automation", merged.automation);
    if (merged.status) p.set("status", merged.status);
    if (merged.range) p.set("range", merged.range);
    return p.toString();
  };
  const qs = (over: Partial<SP>) => {
    const s = buildQs(over);
    return s ? `/automacoes/execucoes?${s}` : "/automacoes/execucoes";
  };
  const exportQs = buildQs({});
  const exportHref = exportQs ? `/automacoes/execucoes/export?${exportQs}` : "/automacoes/execucoes/export";

  return (
    <div>
      <PageHeader
        title="Execuções"
        subtitle={autoName ? `Histórico de "${autoName}". O que cada execução fez, passo a passo.` : "O que cada automação fez de fato, por contato: passo a passo, resultado, motivo e posição na sequência."}
      >
        <div className="flex items-center gap-2">
          <a href={exportHref} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/automacoes" className="btn btn-sm btn-ghost">Voltar</Link>
        </div>
      </PageHeader>

      {/* Surto de falhas */}
      {surge.alert && (
        <div className="mb-4 flex items-start gap-3 rounded-lg border border-danger/30 bg-danger-50 p-4">
          <IconActivity className="mt-0.5 h-5 w-5 shrink-0 text-danger" />
          <div className="text-sm text-danger">
            <p className="font-semibold">Surto de falhas nas últimas 24h: {surge.count} execução(ões) falharam.</p>
            {surge.topCode && <p className="mt-1">Principal motivo: {failCodeLabel(surge.topCode)}. {failCodeFix(surge.topCode)}</p>}
            <Link href={qs({ status: "failed", range: "24h" })} className="mt-1 inline-block link-inherit">Ver as falhas</Link>
          </div>
        </div>
      )}

      {/* Filtros */}
      <div className="flex flex-wrap items-center gap-2">
        {autoName && (
          <Link href={qs({ automation: undefined })} className="btn btn-sm btn-ghost">× {autoName}</Link>
        )}
        {RUN_STATUS_FILTERS.map((f) => (
          <Link key={f.key || "all"} href={qs({ status: f.key || undefined })} aria-current={(statusP ?? "") === f.key || undefined} className="chip">{f.label}</Link>
        ))}
      </div>
      {/* Período */}
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-faint">Período:</span>
        {DATE_RANGES.map((d) => (
          <FilterLink key={d.key || "all"} href={qs({ range: d.key || undefined })} active={(rangeP ?? "") === d.key}>{d.label}</FilterLink>
        ))}
      </div>

      {/* Lista */}
      <div className="stagger-cards mt-4 space-y-2">
        {runs.length === 0 ? (
          <div className="card p-8 text-center" data-runs-empty>
            <p className="text-sm text-faint">
              {autoId || isRunStatus(statusP) || since ? "Nenhuma execução corresponde a estes filtros." : "Nenhuma execução registrada ainda."}
            </p>
            {autoId || isRunStatus(statusP) || since ? (
              <Link href="/automacoes/execucoes" className="btn btn-sm btn-outline mt-3" data-runs-clear>Limpar filtros</Link>
            ) : null}
          </div>
        ) : (
          runs.map((r) => (
            <Link key={r.id} href={`/automacoes/execucoes/${r.id}`} className="card card-hover flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{r.contactLabel}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs ${runStatusBadge[r.status]}`}>{runStatusLabel[r.status]}</span>
                  {r.escalated && <span className="badge badge-danger">escalado</span>}
                </div>
                <p className="mt-1 text-xs text-muted">
                  {r.automationName}
                  {r.trigger ? ` · ${triggerLabel[r.trigger]}` : ""}
                  {r.status === "running" && r.position ? ` · ${r.position}` : ""}
                </p>
                {r.status === "failed" && <p className="mt-0.5 text-xs text-danger">{r.failCode ? failCodeLabel(r.failCode) : r.reason}</p>}
              </div>
              <div className="flex shrink-0 items-center gap-3 text-xs text-faint">
                <span className="flex items-center gap-1"><IconClock className="h-3.5 w-3.5" /> {fmtWhen(r.createdAt)}</span>
                <IconArrowRight className="h-4 w-4" />
              </div>
            </Link>
          ))
        )}
      </div>
      {runs.length === 200 && (
        <p className="mt-3 text-xs text-faint" data-runs-capped>
          Mostrando as 200 execuções mais recentes deste filtro. Use os filtros de período e status para encontrar outras.
        </p>
      )}
    </div>
  );
}
