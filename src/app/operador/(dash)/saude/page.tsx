import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { getSystemHealth, previewClearStuck, listMigrations, listDataOps } from "@/lib/platform/ops-server";
import { clearStuckJobs, revertDataOp, pauseMigration, resumeMigration } from "@/lib/platform/ops-actions";
import {
  HEALTH_LEVEL_LABEL,
  HEALTH_LEVEL_BADGE,
  INTEGRATION_STATUS_LABEL,
  INTEGRATION_STATUS_BADGE,
  MIGRATION_STATE_LABEL,
  MIGRATION_STATE_BADGE,
  DATA_OP_LABEL,
  canPauseMigration,
  canResumeMigration,
  clampProgress,
  type DataOpKind,
} from "@/lib/platform/ops";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Saúde e operações — Ophex" };

type SP = { saved?: string; err?: string };

function fmtDateTime(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}

const SAVED_MSG: Record<string, string> = {
  destravado: "Execuções paradas foram destravadas.",
  "sem-travados": "Nenhuma execução parada no momento.",
  revertido: "Operação revertida. O estado anterior foi restaurado.",
  "migracao-pausada": "Migração pausada.",
  "migracao-retomada": "Migração retomada.",
};
const ERR_MSG: Record<string, string> = {
  motivo: "Informe o motivo para executar a operação.",
  reverter: "Não foi possível reverter esta operação.",
  migracao: "Ação inválida para o estado atual da migração.",
};

export default async function SaudePage({ searchParams }: { searchParams: Promise<SP> }) {
  const op = await requireOperator();
  if (!canOp(op.role, "platform.ops")) redirect("/operador");
  const sp = await searchParams;

  const [health, clearPreview, migrations, dataOps] = await Promise.all([getSystemHealth(), previewClearStuck(), listMigrations(), listDataOps()]);

  return (
    <div className="stagger mx-auto max-w-5xl">
      <div className="mb-5">
        <h1 className="text-lg font-semibold text-ink">Saúde e operações</h1>
        <p className="text-sm text-muted">O back-office de engenharia: saúde do sistema, migrações e operações de dados guardadas. Toda operação direta tem prévia, exige motivo, é auditada e reversível onde dá.</p>
      </div>

      {sp.saved && SAVED_MSG[sp.saved] && <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">{SAVED_MSG[sp.saved]}</div>}
      {sp.err && ERR_MSG[sp.err] && <div className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">{ERR_MSG[sp.err]}</div>}

      {/* Saúde do sistema */}
      <section className="card card-pad" data-health-panel>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Saúde do sistema</h2>
          <span className={`badge ${HEALTH_LEVEL_BADGE[health.level]}`} data-health={health.level}>{HEALTH_LEVEL_LABEL[health.level]}</span>
        </div>
        <div className="stagger-cards mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Metric label="Integrações com erro" value={health.integrationErrors} dataAttr="int-errors" />
          <Metric label="Jobs parados" value={health.stuckJobs} dataAttr="stuck-count" />
          <Metric label="Jobs com falha" value={health.failedJobs} dataAttr="failed-count" />
        </div>

        <div className="mt-4 flex flex-wrap gap-2" data-int-status>
          {health.integrationStatus.map((s) => (
            <span key={s.status} className={`badge ${INTEGRATION_STATUS_BADGE[s.status] ?? "badge-muted"}`}>{INTEGRATION_STATUS_LABEL[s.status] ?? s.status}: {s.n}</span>
          ))}
        </div>

        {health.errorRows.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Integrações com erro por inquilino</h3>
            <ul className="space-y-1 text-sm" data-int-errors-list>
              {health.errorRows.map((r, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-2 border-b border-line pb-1 last:border-0">
                  <span className="text-ink">{r.companyName} · {r.key}</span>
                  <span className="text-muted">{r.detail ?? "Conexão com erro"} · {fmtDateTime(r.at)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {health.stuckRows.length > 0 && (
          <div className="mt-4">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Execuções paradas (fila travada)</h3>
            <ul className="space-y-1 text-sm" data-stuck-list>
              {health.stuckRows.map((r) => (
                <li key={r.id} className="flex flex-wrap justify-between gap-2 border-b border-line pb-1 last:border-0" data-stuck-row>
                  <span className="text-ink">{r.companyName} · {r.contactLabel}</span>
                  <span className="text-muted">{r.summary} · desde {fmtDateTime(r.createdAt)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Operações de dados */}
      <section className="card card-pad mt-5" data-data-ops>
        <h2 className="mb-1 text-sm font-semibold">Operações de dados</h2>
        <p className="mb-3 text-xs text-muted">Guardadas: prévia, motivo obrigatório, auditoria e desfazer. Use com cautela.</p>

        <div className="rounded-lg border border-line p-3" data-clear-op>
          <div className="flex items-center justify-between">
            <span className="text-sm font-medium text-ink">{DATA_OP_LABEL.clear_stuck}</span>
            <span className="text-xs text-muted" data-clear-preview>{clearPreview.count} execução(ões) seriam afetadas</span>
          </div>
          <form action={clearStuckJobs} className="mt-2 space-y-2" data-clear-form>
            <textarea name="reason" rows={2} placeholder="Motivo da operação" className="textarea w-full" aria-label="Motivo da operação" />
            <SubmitButton className="btn btn-sm btn-danger-ghost" disabled={clearPreview.count === 0} pendingLabel="Destravando...">Destravar {clearPreview.count > 0 ? `(${clearPreview.count})` : ""}</SubmitButton>
          </form>
        </div>

        <div className="mt-4">
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Histórico de operações</h3>
          {dataOps.length === 0 ? (
            <p className="text-sm text-muted" data-no-ops>Nenhuma operação de dados executada.</p>
          ) : (
            <ul className="space-y-2 text-sm" data-ops-list>
              {dataOps.map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-0" data-dataop={o.id} data-dataop-reverted={o.reverted ? "1" : "0"}>
                  <span className="text-ink">
                    {DATA_OP_LABEL[o.kind as DataOpKind] ?? o.kind} · {o.affectedCount} registro(s) · {o.operatorName}
                    {o.reverted && <span className="badge badge-muted ml-2">Revertida</span>}
                    <span className="block text-xs text-faint">Motivo: {o.reason} · {fmtDateTime(o.createdAt)}</span>
                  </span>
                  {!o.reverted && (
                    <form action={revertDataOp} data-revert-form><input type="hidden" name="id" value={o.id} /><SubmitButton className="btn btn-xs btn-outline" pendingLabel="Desfazendo...">Desfazer</SubmitButton></form>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Migrações */}
      <section className="card card-pad mt-5" data-migrations>
        <h2 className="mb-3 text-sm font-semibold">Migrações</h2>
        {migrations.length === 0 ? (
          <p className="text-sm text-muted" data-no-migrations>Nenhuma migração registrada.</p>
        ) : (
          <ul className="stagger-cards space-y-3" data-migration-list>
            {migrations.map((m) => (
              <li key={m.id} className="rounded-lg border border-line p-3" data-migration={m.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <span className="font-medium text-ink">{m.name}</span>
                    <span className={`badge ${MIGRATION_STATE_BADGE[m.state]}`} data-mig-state={m.state}>{MIGRATION_STATE_LABEL[m.state]}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    {canPauseMigration(m.state) && (
                      <form action={pauseMigration} data-pause-form><input type="hidden" name="id" value={m.id} /><SubmitButton className="btn btn-xs btn-ghost" pendingLabel="Pausando...">Pausar</SubmitButton></form>
                    )}
                    {canResumeMigration(m.state) && (
                      <form action={resumeMigration} data-resume-form><input type="hidden" name="id" value={m.id} /><SubmitButton className="btn btn-xs btn-outline" pendingLabel="Retomando...">Retomar</SubmitButton></form>
                    )}
                  </span>
                </div>
                {m.description && <p className="mt-1 text-xs text-muted">{m.description}</p>}
                <div className="mt-2 h-2 w-full overflow-hidden rounded bg-surface-2">
                  <div className="bar-grow h-full bg-brand" style={{ width: `${clampProgress(m.progress)}%` }} data-mig-progress={clampProgress(m.progress)} />
                </div>
                <p className="mt-1 text-[11px] text-faint">{clampProgress(m.progress)}% · atualizado {fmtDateTime(m.updatedAt)}{m.note ? ` · ${m.note}` : ""}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Metric({ label, value, dataAttr }: { label: string; value: number; dataAttr: string }) {
  return (
    <div className="card card-pad">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{label}</div>
      <div className={`mt-1 text-lg font-semibold ${value > 0 ? "text-ink" : "text-faint"}`} {...{ [`data-${dataAttr}`]: value }}>{value}</div>
    </div>
  );
}
