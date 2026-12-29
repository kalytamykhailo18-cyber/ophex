import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, asc, desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { tasks, taskChecklist, taskComments, taskActivity, taskWatchers, teamMembers, users, patients } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import {
  updateTask,
  setTaskPriority,
  setTaskDue,
  assignTask,
  completeTask,
  reopenTask,
  setTaskStatus,
  snoozeTask,
  addChecklistItem,
  toggleChecklistItem,
  deleteChecklistItem,
  addComment,
  toggleWatch,
  deleteTask,
} from "@/lib/actions/tasks";
import {
  taskStatusLabel,
  taskStatusBadge,
  taskPriorityLabel,
  taskPriorityBadge,
  taskTypeLabel,
  taskSourceLabel,
  taskRecurrenceLabel,
  dueLabel,
  isOverdue,
  isSnoozed,
  canManageTeamTasks,
} from "@/lib/tasks";
import PageHeader from "@/components/PageHeader";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ChecklistToggleButton from "@/components/tarefas/ChecklistToggleButton";
import { IconCheck, IconClock, IconX } from "@/components/icons";

export const metadata = { title: "Tarefa" };

const fmtDateTime = (d: Date | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "medium", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");
// Formata um instante como "YYYY-MM-DDTHH:MM" no fuso da clínica (Brasília) para
// o <input datetime-local>. Roda no servidor (UTC), então usa partes em SP — não
// os getters locais — senão o campo viria ~3h deslocado e o round-trip com
// parseDue (que lê como SP) ficaria errado.
function toLocalInput(d: Date | null): string {
  if (!d) return "";
  const p: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(d))) {
    if (part.type !== "literal") p[part.type] = part.value;
  }
  const hour = p.hour === "24" ? "00" : p.hour;
  return `${p.year}-${p.month}-${p.day}T${hour}:${p.minute}`;
}

export default async function TarefaDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireCap(user, "tasks.view");
  const { id } = await params;
  const manage = canManageTeamTasks(user.role);

  const creator = alias(users, "creator");
  const assignee = alias(users, "assignee");
  const rows = await db
    .select({
      t: tasks,
      assigneeName: assignee.name,
      creatorName: creator.name,
      contactName: patients.name,
    })
    .from(tasks)
    .leftJoin(assignee, eq(tasks.assigneeId, assignee.id))
    .leftJoin(creator, eq(tasks.createdBy, creator.id))
    .leftJoin(patients, eq(tasks.linkContactId, patients.id))
    .where(and(eq(tasks.id, id), tenantFilter(user, tasks.companyId, tasks.clinicId)))
    .limit(1);
  const row = rows[0];
  if (!row) notFound();
  const t = row.t;

  // Visibilidade: gestão vê tudo em escopo; os demais só se forem responsável,
  // criador ou observador. Fora disso, a tarefa não é exibida.
  const watchRows = await db.select({ userId: taskWatchers.userId }).from(taskWatchers).where(eq(taskWatchers.taskId, id));
  const watcherIds = new Set(watchRows.map((w) => w.userId));
  // Tarefa atribuída a uma EQUIPE do usuário também é "dele" — mesma regra da
  // lista (tarefas/page.tsx: tasks.assignedTeamId ∈ equipes do usuário conta como
  // "Minhas"). Sem isto, um membro (não-gestão) via a tarefa da equipe na lista,
  // clicava e caía em /sem-permissao — a tarefa sumia ao abrir. Consulta só quando
  // a tarefa tem equipe, checando apenas essa equipe (barata).
  let inMyTeam = false;
  if (t.assignedTeamId) {
    const mt = await db
      .select({ teamId: teamMembers.teamId })
      .from(teamMembers)
      .where(and(eq(teamMembers.companyId, user.companyId), eq(teamMembers.userId, user.id), eq(teamMembers.teamId, t.assignedTeamId)))
      .limit(1);
    inMyTeam = mt.length > 0;
  }
  const visible = manage || t.assigneeId === user.id || t.createdBy === user.id || watcherIds.has(user.id) || inMyTeam;
  if (!visible) redirect("/sem-permissao");

  const [checklist, comments, activity, watchers, teammates] = await Promise.all([
    db.select().from(taskChecklist).where(eq(taskChecklist.taskId, id)).orderBy(asc(taskChecklist.position), asc(taskChecklist.createdAt)),
    db.select().from(taskComments).where(eq(taskComments.taskId, id)).orderBy(asc(taskComments.createdAt)),
    db.select().from(taskActivity).where(eq(taskActivity.taskId, id)).orderBy(desc(taskActivity.createdAt)).limit(50),
    watcherIds.size
      ? db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.companyId, user.companyId)))
      : Promise.resolve([] as { id: string; name: string }[]),
    manage
      ? db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.companyId, user.companyId), eq(users.active, true))).orderBy(users.name)
      : Promise.resolve([] as { id: string; name: string }[]),
  ]);
  const watcherNames = watchers.filter((w) => watcherIds.has(w.id));

  const now = new Date();
  const overdue = isOverdue(t.status, t.dueAt, now);
  const snoozed = isSnoozed(t.snoozedUntil, now);
  const done = t.status === "done";
  const isWatching = watcherIds.has(user.id);
  const checklistDone = checklist.filter((c) => c.done).length;
  const checklistOpen = checklist.length - checklistDone;

  return (
    <div className="mx-auto max-w-5xl stagger">
      <PageHeader backHref="/tarefas" backLabel="Voltar" title={t.title} subtitle={`${taskTypeLabel[t.type]} · criada por ${row.creatorName ?? t.sourceLabel ?? taskSourceLabel[t.source]}`}>
      </PageHeader>

      {/* Banner de estado */}
      {overdue ? (
        <div className="anim-field mb-4 rounded-xl border border-danger/30 bg-danger-50 px-4 py-3 text-sm text-danger">
          Esta tarefa está atrasada ({dueLabel(t.dueAt, now)}). Nada vence em silêncio: conclua, reprograme ou adie com um motivo.
        </div>
      ) : done ? (
        <div className="anim-field mb-4 rounded-xl border border-success/30 bg-success-50 px-4 py-3 text-sm text-success">
          Concluída em {fmtDateTime(t.completedAt)}.{t.recurrence !== "none" ? " A próxima ocorrência foi gerada automaticamente." : ""}
        </div>
      ) : snoozed ? (
        <div className="anim-field mb-4 rounded-xl border border-line bg-surface-2 px-4 py-3 text-sm text-muted">
          Adiada (soneca) até {fmtDateTime(t.snoozedUntil)}. O prazo não mudou; ela volta às visões de hoje na data da soneca.
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        {/* Coluna principal */}
        <div className="stagger-cards space-y-5 lg:col-span-2">
          {/* Ações de estado */}
          <div className="card card-pad flex flex-wrap items-center gap-2">
            <span className={`badge ${taskStatusBadge[t.status]}`}>{taskStatusLabel[t.status]}</span>
            {!done ? (
              <>
                {checklistOpen > 0 ? (
                  <ConfirmSubmitButton
                    action={completeTask}
                    fields={{ id: t.id }}
                    triggerLabel={<><IconCheck className="h-4 w-4" /> Concluir</>}
                    triggerClassName="btn btn-sm btn-primary"
                    triggerProps={{ "data-complete-task": "yes" }}
                    danger={false}
                    title="Concluir com itens em aberto?"
                    description={<>Ainda {checklistOpen === 1 ? "há 1 item" : `há ${checklistOpen} itens`} do checklist {checklistOpen === 1 ? "em aberto" : "em aberto"} ({checklistDone}/{checklist.length} concluídos). Você pode concluir assim mesmo, mas confira se nada ficou pendente.</>}
                    confirmLabel="Concluir mesmo assim"
                    cancelLabel="Voltar"
                    successMessage="Tarefa concluída."
                  />
                ) : (
                  <form action={completeTask}><input type="hidden" name="id" value={t.id} /><SubmitButton className="btn btn-sm btn-primary" pendingLabel="Concluindo..."><IconCheck className="h-4 w-4" /> Concluir</SubmitButton></form>
                )}
                {t.status === "todo" ? (
                  <form action={setTaskStatus}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="status" value="doing" /><SubmitButton className="btn btn-sm btn-outline">Iniciar</SubmitButton></form>
                ) : (
                  <form action={setTaskStatus}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="status" value="todo" /><SubmitButton className="btn btn-sm btn-ghost">Voltar p/ a fazer</SubmitButton></form>
                )}
              </>
            ) : (
              <form action={reopenTask}><input type="hidden" name="id" value={t.id} /><SubmitButton className="btn btn-sm btn-outline">Reabrir</SubmitButton></form>
            )}
            <form action={toggleWatch}><input type="hidden" name="taskId" value={t.id} /><SubmitButton className="btn btn-sm btn-ghost">{isWatching ? "Deixar de acompanhar" : "Acompanhar"}</SubmitButton></form>
          </div>

          {/* Editor */}
          <form action={updateTask} className="card card-pad space-y-3">
            <h2 className="section-title">Detalhes</h2>
            <input type="hidden" name="id" value={t.id} />
            <div><label className="label">Título</label><input name="title" required defaultValue={t.title} className="input" /></div>
            <div><label className="label">Descrição</label><textarea name="description" rows={4} defaultValue={t.description ?? ""} className="input" placeholder="Contexto, o que precisa ser feito, o combinado..." /></div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="label">Tipo</label>
                <select name="type" defaultValue={t.type} className="select">
                  {Object.entries(taskTypeLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Recorrência</label>
                <select name="recurrence" defaultValue={t.recurrence} className="select">
                  {Object.entries(taskRecurrenceLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
            </div>
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar detalhes</SubmitButton>
          </form>

          {/* Checklist */}
          <div className="card card-pad space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="section-title">Checklist</h2>
              {checklist.length > 0 ? <span className="text-xs text-faint">{checklistDone}/{checklist.length} concluídos</span> : null}
            </div>
            {checklist.length > 0 ? (
              <ul className="space-y-1">
                {checklist.map((c) => (
                  <li key={c.id} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                    <form action={toggleChecklistItem} className="min-w-0 flex-1">
                      <input type="hidden" name="itemId" value={c.id} />
                      {/* Toda a linha do item é clicável (não só o quadradinho de
                          5px): clicar o texto marca/desmarca, que é o esperado num
                          checklist e dá um alvo de toque bem maior. */}
                      <ChecklistToggleButton done={c.done} label={c.label} />
                    </form>
                    <form action={deleteChecklistItem}><input type="hidden" name="itemId" value={c.id} /><SubmitButton className="rounded text-muted transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-danger" pendingLabel="" aria-label="Remover item"><IconX className="h-4 w-4" /></SubmitButton></form>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-faint">Sem itens. Quebre a tarefa em passos verificáveis.</p>}
            <form action={addChecklistItem} className="flex items-center gap-2">
              <input type="hidden" name="taskId" value={t.id} />
              <input name="label" required className="input input-sm flex-1" placeholder="Novo item do checklist" />
              <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Adicionando...">Adicionar</SubmitButton>
            </form>
          </div>

          {/* Comentários */}
          <div className="card card-pad space-y-3">
            <h2 className="section-title">Comentários</h2>
            {comments.length > 0 ? (
              <ul className="space-y-3">
                {comments.map((c) => (
                  <li key={c.id} className="border-l-2 border-line pl-3">
                    <div className="text-xs text-faint">{c.authorName} · {fmtDateTime(c.createdAt)}</div>
                    <div className="whitespace-pre-wrap text-sm text-ink">{c.body}</div>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-faint">Nenhum comentário ainda.</p>}
            <form action={addComment} className="space-y-2">
              <input type="hidden" name="taskId" value={t.id} />
              <textarea name="body" required rows={2} className="input" placeholder="Escreva um comentário. Use @nome para marcar um colega como observador." />
              <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Enviando...">Comentar</SubmitButton>
            </form>
          </div>
        </div>

        {/* Barra lateral */}
        <div className="stagger-cards space-y-5">
          {/* Prioridade */}
          <form action={setTaskPriority} className="card card-pad space-y-2">
            <label className="label">Prioridade</label>
            <div className="flex items-center gap-2">
              <input type="hidden" name="id" value={t.id} />
              <select name="priority" defaultValue={t.priority} className="select">
                {Object.entries(taskPriorityLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <SubmitButton className="btn btn-sm btn-outline">Definir</SubmitButton>
            </div>
            <span className={`badge ${taskPriorityBadge[t.priority]}`}>{taskPriorityLabel[t.priority]}</span>
          </form>

          {/* Prazo + soneca */}
          <div className="card card-pad space-y-3">
            <form action={setTaskDue} className="space-y-2">
              <label className="label">Prazo</label>
              <input type="hidden" name="id" value={t.id} />
              <input name="dueAt" type="datetime-local" defaultValue={toLocalInput(t.dueAt)} className="input" />
              <SubmitButton className="btn btn-sm btn-outline w-full" pendingLabel="Salvando...">Salvar prazo</SubmitButton>
              {t.dueAt ? <p className={`text-xs ${overdue ? "font-semibold text-danger" : "text-faint"}`}><IconClock className="mr-0.5 inline h-3 w-3" />{dueLabel(t.dueAt, now)}</p> : null}
            </form>
            {!done ? (
              <form action={snoozeTask} className="space-y-2 border-t border-line pt-3">
                <label className="label">Adiar (soneca)</label>
                <input type="hidden" name="id" value={t.id} />
                {/* min=agora: adiar para o passado não adiaria nada (snoozedUntil
                    <= agora já conta como não adiada) e geraria um "adiada até ..."
                    enganoso. A validação nativa evita o engano antes de enviar. */}
                <input name="until" type="datetime-local" required min={toLocalInput(new Date())} className="input" data-snooze-until />
                <input name="reason" type="text" maxLength={200} placeholder="Motivo (opcional, fica no histórico)" className="input" data-snooze-reason />
                <SubmitButton className="btn btn-sm btn-ghost w-full" pendingLabel="Adiando...">Adiar</SubmitButton>
              </form>
            ) : null}
          </div>

          {/* Responsável */}
          <div className="card card-pad space-y-2">
            <label className="label">Responsável</label>
            <div className="text-sm text-ink">{row.assigneeName ?? "Sem responsável"}</div>
            {manage ? (
              <form action={assignTask} className="flex items-center gap-2">
                <input type="hidden" name="id" value={t.id} />
                <select name="assigneeId" defaultValue={t.assigneeId ?? ""} className="select">
                  <option value="">Sem responsável</option>
                  {teammates.map((m) => <option key={m.id} value={m.id}>{m.id === user.id ? `${m.name} (eu)` : m.name}</option>)}
                </select>
                <SubmitButton className="btn btn-sm btn-outline">Atribuir</SubmitButton>
              </form>
            ) : (
              t.assigneeId !== user.id ? (
                <form action={assignTask}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="assigneeId" value={user.id} /><SubmitButton className="btn btn-sm btn-ghost">Assumir</SubmitButton></form>
              ) : null
            )}
          </div>

          {/* Registro de contexto */}
          <div className="card card-pad space-y-2">
            <label className="label">Vinculada a</label>
            {row.contactName ? (
              <Link href={`/pacientes/${t.linkContactId}`} className="link text-sm">{row.contactName}</Link>
            ) : t.linkAppointmentId ? (
              <Link href={`/agenda/${t.linkAppointmentId}`} className="link text-sm">Uma consulta da agenda</Link>
            ) : t.linkPaymentId ? (
              <Link href={`/financeiro/${t.linkPaymentId}`} className="link text-sm">Uma cobrança</Link>
            ) : (
              <p className="text-sm text-faint">Sem registro vinculado.</p>
            )}
          </div>

          {/* Observadores */}
          <div className="card card-pad space-y-2">
            <label className="label">Observadores</label>
            {watcherNames.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {watcherNames.map((w) => <span key={w.id} className="badge badge-muted">{w.name}</span>)}
              </div>
            ) : <p className="text-sm text-faint">Ninguém acompanhando.</p>}
          </div>

          {/* Linha do tempo */}
          <div className="card card-pad space-y-2">
            <label className="label">Atividade</label>
            <ul className="space-y-2 text-xs">
              {activity.map((a) => (
                <li key={a.id} className="flex flex-col">
                  <span className="text-ink">{a.action === "created" ? "Criada" : a.detail ?? a.action}</span>
                  <span className="text-faint">{a.actorName} · {fmtDateTime(a.createdAt)}</span>
                </li>
              ))}
              {activity.length === 50 ? (
                <li className="pt-1 text-[11px] text-faint" data-activity-capped>Mostrando as 50 atividades mais recentes.</li>
              ) : null}
            </ul>
          </div>

          {/* Excluir (gestão ou criador) */}
          {manage || t.createdBy === user.id ? (
            <div className="card card-pad">
              <ConfirmFormButton
                action={deleteTask}
                fields={{ id: t.id }}
                triggerLabel="Excluir tarefa"
                triggerClassName="btn btn-sm btn-danger-ghost w-full"
                title="Excluir esta tarefa?"
                description={<>A tarefa <strong>{t.title}</strong> será removida com seu checklist, comentários e histórico. Esta ação não pode ser desfeita.</>}
                confirmLabel="Excluir tarefa"
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
