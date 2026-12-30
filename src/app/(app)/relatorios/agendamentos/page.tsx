import Link from "next/link";
import { requireUser } from "@/lib/guard";
import { reportOptionsFor, listSchedules, recentExports, companyUsers } from "@/lib/report-schedules-server";
import { createSchedule, toggleSchedule, deleteSchedule } from "@/lib/actions/report-schedules";
import { FREQUENCIES, FORMATS, freqLabel, formatLabel, STATUS_LABEL, STATUS_BADGE, canScheduleForOthers } from "@/lib/report-schedules";
import PageHeader from "@/components/PageHeader";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Agendamentos e exportações" };

const fmtDateTime = (d: Date | string | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");

type SP = { err?: string };
const ERRORS: Record<string, string> = {
  aprovacao: "Para enviar um relatório sensível por e-mail externo, marque a caixa de aprovação de dados sensíveis. O agendamento não foi criado.",
  email: "Nenhum dos e-mails externos informados é válido. Corrija o endereço ou deixe o campo vazio para entregar só à equipe. O agendamento não foi criado.",
};

export default async function SchedulesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  const { err } = await searchParams;
  const errorMsg = err ? ERRORS[err] : null;
  const options = await reportOptionsFor(user);
  const schedules = await listSchedules(user);
  const exportsList = await recentExports(user);
  const forOthers = canScheduleForOthers(user.role);
  const users = forOthers ? await companyUsers(user) : [];

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader backHref="/relatorios" backLabel="Relatórios" title="Agendamentos e exportações" subtitle="Receba relatórios numa cadência e acompanhe as exportações recentes.">
        <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
      </PageHeader>

      {errorMsg && (
        <div data-schedule-error className="anim-field mb-4 rounded-lg border border-danger/30 bg-danger-50 p-3 text-sm text-danger">
          {errorMsg}
        </div>
      )}

      {options.length === 0 ? (
        <div className="card p-6 text-sm text-muted">Você ainda não tem relatórios disponíveis para agendar.</div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
          {/* Novo agendamento */}
          <form action={createSchedule} className="card space-y-3 p-4">
            <p className="text-xs font-medium text-faint">Novo agendamento</p>
            <label className="block text-sm">
              <span className="mb-1 block text-xs font-medium text-faint">Relatório</span>
              <select name="report" className="input input-sm w-full" defaultValue={`${options[0].kind}:${options[0].ref}`}>
                {options.map((o) => (
                  <option key={`${o.kind}:${o.ref}`} value={`${o.kind}:${o.ref}`}>{o.label}{o.sensitive ? " (sensível)" : ""}</option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-sm">
                <span className="mb-1 block text-xs font-medium text-faint">Frequência</span>
                <select name="frequency" defaultValue="weekly" className="input input-sm w-full">
                  {FREQUENCIES.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-xs font-medium text-faint">Formato</span>
                <select name="format" defaultValue="in_app" className="input input-sm w-full">
                  {FORMATS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                </select>
              </label>
            </div>

            {forOthers ? (
              <>
                <div className="text-sm">
                  <span className="mb-1 block text-xs font-medium text-faint">Destinatários (equipe)</span>
                  <div className="max-h-32 space-y-1 overflow-auto rounded border border-line p-2">
                    {users.map((u) => (
                      <label key={u.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" name="recipientUser" value={u.id} defaultChecked={u.id === user.id} />
                        <span>{u.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <label className="block text-sm">
                  <span className="mb-1 block text-xs font-medium text-faint">E-mail externo (opcional, separado por vírgula)</span>
                  <input name="externalEmail" placeholder="parceiro@exemplo.com" className="input input-sm w-full" />
                </label>
                <label className="flex items-start gap-2 rounded bg-warn-50 p-2 text-xs text-warn">
                  <input type="checkbox" name="approveSensitive" className="mt-0.5" />
                  <span>Aprovo o envio de dados sensíveis para e-mail externo. Exigido para relatórios sensíveis por e-mail; fica registrado na auditoria.</span>
                </label>
              </>
            ) : (
              <p className="rounded bg-surface-2 p-2 text-xs text-muted">O relatório será entregue a você. Enviar para outras pessoas ou e-mails externos é uma função do dono ou administrador.</p>
            )}

            <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Agendando...">Agendar</SubmitButton>
            <p className="text-[11px] text-faint">No app, cada pessoa vê a própria fatia ao abrir. O envio por e-mail roda quando o canal de e-mail estiver conectado.</p>
          </form>

          {/* Lista de agendamentos */}
          <div className="space-y-3">
            <h2 className="text-sm font-semibold">Agendamentos</h2>
            {schedules.length === 0 ? (
              <p className="text-sm text-faint">Nenhum agendamento ainda. Crie um ao lado.</p>
            ) : (
              schedules.map((s) => (
                <div key={s.id} className="card p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">{s.label}{!s.enabled && <span className="badge badge-muted ml-2">pausado</span>}</p>
                      <p className="mt-0.5 text-xs text-faint">{freqLabel(s.frequency)} · {formatLabel(s.format)} · {s.recipients.length} destinatário(s)</p>
                      <p className="mt-1 text-xs text-faint">Próxima: {fmtDateTime(s.nextRunAt)} · <span className={`badge ${STATUS_BADGE[s.lastStatus]}`}>{STATUS_LABEL[s.lastStatus]}</span></p>
                      {s.lastRunAt && <p className="mt-0.5 text-[11px] text-faint">Última execução: {fmtDateTime(s.lastRunAt)}</p>}
                      {s.lastError && <p className={`mt-1 text-[11px] ${s.lastStatus === "failed" ? "text-danger" : "text-warn"}`}>{s.lastError}</p>}
                      {s.requiresApproval && s.approvedByName && <p className="mt-1 text-[11px] text-warn">Dado sensível por e-mail externo aprovado por {s.approvedByName}.</p>}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <form action={toggleSchedule}><input type="hidden" name="id" value={s.id} /><SubmitButton className="btn btn-xs btn-ghost" pendingLabel={s.enabled ? "Pausando..." : "Reativando..."}>{s.enabled ? "Pausar" : "Reativar"}</SubmitButton></form>
                      <ConfirmSubmitButton
                        action={deleteSchedule}
                        fields={{ id: s.id }}
                        triggerLabel="Remover"
                        triggerClassName="btn btn-xs btn-danger-ghost"
                        title="Remover este envio agendado?"
                        description={<>O agendamento <strong>{s.label}</strong> deixa de ser enviado. Esta ação não pode ser desfeita.</>}
                        confirmLabel="Remover agendamento"
                        successMessage="Agendamento removido."
                      />
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Central de exportações */}
      <section className="mt-8">
        <h2 className="mb-2 text-sm font-semibold">Exportações recentes</h2>
        {exportsList.length === 0 ? (
          <p className="text-sm text-faint">Nenhuma exportação registrada ainda. Ao exportar um relatório, ele aparece aqui.</p>
        ) : (
          <>
            {/* Mobile: cartões (a tabela rolaria na horizontal). */}
            <ul className="stagger space-y-2 md:hidden" data-export-cards>
              {exportsList.map((e) => (
                <li key={e.id} className="card card-pad">
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 text-sm font-medium text-ink">{e.targetLabel ?? e.detail}{e.action === "clinical.report.export" && <span className="badge badge-warn ml-2">clínico</span>}</span>
                    <span className="badge badge-success shrink-0">Concluída</span>
                  </div>
                  <p className="mt-1 text-xs text-muted">{e.actorName} · {fmtDateTime(e.createdAt)}</p>
                </li>
              ))}
            </ul>
            {/* Desktop: tabela. */}
            <div className="card hidden overflow-x-auto md:block">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-faint"><th className="p-3 font-medium">Exportação</th><th className="p-3 font-medium">Por</th><th className="p-3 font-medium">Quando</th><th className="p-3 text-right font-medium">Status</th></tr></thead>
                <tbody className="stagger">
                  {exportsList.map((e) => (
                    <tr key={e.id} className="border-t border-line">
                      <td className="p-3">{e.targetLabel ?? e.detail}{e.action === "clinical.report.export" && <span className="badge badge-warn ml-2">clínico</span>}</td>
                      <td className="p-3 text-muted">{e.actorName}</td>
                      <td className="p-3 text-muted">{fmtDateTime(e.createdAt)}</td>
                      <td className="p-3 text-right"><span className="badge badge-success">Concluída</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        <p className="mt-2 text-xs text-faint">As exportações ficam registradas na auditoria. A exportação de dados clínicos é um acesso à parte e aparece marcada.</p>
      </section>
    </div>
  );
}
