import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { automationRuns, automations } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { runStatusLabel, runStatusBadge, triggerLabel } from "@/lib/automations";
import {
  RUN_STEP_RESULT,
  failCodeLabel,
  failCodeFix,
  canRetryRun,
  retryGuidance,
  fmtDuration,
} from "@/lib/automation-runs";
import { retryRunStep, removeFromSequence } from "@/lib/actions/automation-runs";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconClock } from "@/components/icons";

export const metadata = { title: "Execução" };
const fmtWhen = (d: Date | string | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");

export default async function ExecucaoDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  const { id } = await params;

  const [row] = await db
    .select({
      run: automationRuns,
      automationName: automations.name,
      automationId: automations.id,
    })
    .from(automationRuns)
    .innerJoin(automations, eq(automations.id, automationRuns.automationId))
    .where(and(eq(automationRuns.id, id), eq(automationRuns.companyId, user.companyId)))
    .limit(1);
  if (!row) notFound();
  const r = row.run;
  const failed = r.status === "failed";
  const running = r.status === "running";

  return (
    <div className="mx-auto max-w-2xl">
      <PageHeader backHref={`/automacoes/execucoes?automation=${row.automationId}`} backLabel="Voltar ao log" title={r.contactLabel} subtitle={`Execução de "${row.automationName}"`} />

      {/* Resumo */}
      <div className="card p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-2 py-0.5 text-xs ${runStatusBadge[r.status]}`}>{runStatusLabel[r.status]}</span>
          {r.escalated && <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs text-red-800">escalado para a equipe</span>}
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          <dt className="opacity-60">Automação</dt>
          <dd><Link href={`/automacoes/${row.automationId}`} className="text-brand hover:underline">{row.automationName}</Link></dd>
          <dt className="opacity-60">Gatilho</dt>
          <dd>{r.trigger ? triggerLabel[r.trigger] : "—"}</dd>
          <dt className="opacity-60">Quando</dt>
          <dd className="flex items-center gap-1"><IconClock className="h-3.5 w-3.5 opacity-60" /> {fmtWhen(r.createdAt)}</dd>
          <dt className="opacity-60">Duração</dt>
          <dd>{fmtDuration(r.durationMs)}</dd>
          {running && (
            <>
              <dt className="opacity-60">Posição</dt>
              <dd>{r.position ?? "em andamento"}</dd>
            </>
          )}
        </dl>
      </div>

      {/* Falha: motivo (mesmo texto da caixa de entrada) + correção + retry */}
      {failed && (
        <div className="card mt-4 border-red-200 bg-red-50/40 p-5">
          <h2 className="text-sm font-semibold text-red-800">Por que falhou</h2>
          <p className="mt-1 text-sm text-red-800">{failCodeLabel(r.failCode)}{r.reason ? ` — ${r.reason}` : ""}</p>
          {failCodeFix(r.failCode) && (
            <p className="mt-2 text-sm"><span className="font-medium">Como corrigir:</span> {failCodeFix(r.failCode)}</p>
          )}
          <p className="mt-2 text-xs opacity-70">{retryGuidance(r)}</p>
          <div className="mt-3 flex items-center gap-2">
            {canRetryRun(r) ? (
              <form action={retryRunStep}>
                <input type="hidden" name="id" value={r.id} />
                <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Reprocessando...">Reprocessar o passo</SubmitButton>
              </form>
            ) : (
              <button type="button" disabled className="btn btn-sm btn-outline opacity-50">Reprocessar o passo</button>
            )}
          </div>
        </div>
      )}

      {/* Passo a passo */}
      <div className="card mt-4 p-5">
        <h2 className="text-sm font-medium">Passo a passo</h2>
        {(!r.steps || r.steps.length === 0) ? (
          <p className="mt-2 text-xs opacity-60">Sem passos registrados.</p>
        ) : (
          <ol className="mt-3 space-y-3">
            {r.steps.map((s, i) => {
              const meta = RUN_STEP_RESULT[s.result];
              return (
                <li key={i} className="flex items-start gap-3">
                  <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/5 text-[11px]">{i + 1}</span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{s.label}</span>
                      <span className={`rounded-full px-2 py-0.5 text-xs ${meta.badge}`}>{meta.label}</span>
                      {s.at && <span className="text-xs opacity-50">{fmtWhen(s.at)}</span>}
                    </div>
                    {s.reason && <p className="mt-0.5 text-xs opacity-70">{s.reason}</p>}
                    {s.failCode && <p className="mt-0.5 text-xs text-red-700">{failCodeFix(s.failCode)}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      {/* Em andamento: tirar da sequência */}
      {running && (
        <div className="card mt-4 flex flex-wrap items-center justify-between gap-3 p-5">
          <div>
            <h2 className="text-sm font-medium">Remover da sequência</h2>
            <p className="mt-1 text-xs opacity-70">Encerra a inscrição deste contato. Os próximos passos não acontecem.</p>
          </div>
          <ConfirmSubmitButton
            action={removeFromSequence}
            fields={{ id: r.id }}
            triggerLabel="Remover da sequência"
            triggerClassName="btn btn-sm btn-outline"
            triggerProps={{ "data-run-remove": "" }}
            danger={false}
            title="Remover este contato da sequência?"
            description={<>A inscrição de <strong>{r.contactLabel}</strong> é encerrada e os próximos passos não acontecem. O histórico desta execução é mantido.</>}
            confirmLabel="Remover da sequência"
            cancelLabel="Voltar"
            successMessage="Contato removido da sequência."
          />
        </div>
      )}
    </div>
  );
}
