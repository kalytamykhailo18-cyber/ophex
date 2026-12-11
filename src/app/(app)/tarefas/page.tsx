import Link from "next/link";
import { and, desc, eq, inArray, lt, or, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { tasks, taskChecklist, taskComments, users, patients, clinics, teams, teamMembers } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { createTask, completeTask, reopenTask, setTaskStatus } from "@/lib/actions/tasks";
import {
  taskStatusLabel,
  taskStatusBadge,
  taskPriorityLabel,
  taskPriorityBadge,
  taskTypeLabel,
  taskSourceLabel,
  taskSourceBadge,
  PRIORITY_ORDER,
  TASK_VIEW_LABEL,
  dueLabel,
  isOverdue,
  isSnoozed,
  canManageTeamTasks,
  type TaskView,
} from "@/lib/tasks";
import PageHeader from "@/components/PageHeader";
import { IconCheck, IconArrowRight, IconClock } from "@/components/icons";

export const metadata = { title: "Tarefas" };

type StatusFilter = "open" | "todo" | "doing" | "done" | "overdue" | "all";
type Layout = "list" | "board";

const STATUS_FILTERS: { key: StatusFilter; label: string }[] = [
  { key: "open", label: "Em aberto" },
  { key: "overdue", label: "Atrasadas" },
  { key: "todo", label: "A fazer" },
  { key: "doing", label: "Em andamento" },
  { key: "done", label: "Concluídas" },
  { key: "all", label: "Todas" },
];

type Row = {
  id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  type: string;
  dueAt: Date | null;
  snoozedUntil: Date | null;
  source: string;
  sourceLabel: string | null;
  recurrence: string;
  assigneeId: string | null;
  assigneeName: string | null;
  assignedTeamId: string | null;
  teamName: string | null;
  linkContactId: string | null;
  contactName: string | null;
};

export default async function TarefasPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; status?: string; layout?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "tasks.view");
  const sp = await searchParams;
  const manage = canManageTeamTasks(user.role);
  // Quem não é gestão não tem visão de equipe: cai sempre em "minhas".
  const view: TaskView = sp.view === "team" && manage ? "team" : "my";
  const status: StatusFilter =
    (["open", "todo", "doing", "done", "overdue", "all"] as StatusFilter[]).includes(sp.status as StatusFilter)
      ? (sp.status as StatusFilter)
      : "open";
  const layout: Layout = sp.layout === "board" ? "board" : "list";

  // Equipes às quais o usuário pertence: tarefas na fila dessas equipes também são "minhas".
  const myTeamRows = await db
    .select({ teamId: teamMembers.teamId })
    .from(teamMembers)
    .where(and(eq(teamMembers.companyId, user.companyId), eq(teamMembers.userId, user.id)));
  const myTeamIds = myTeamRows.map((t) => t.teamId);

  const conds: SQL[] = [tenantFilter(user, tasks.companyId, tasks.clinicId)];
  if (view === "my") {
    const mine = myTeamIds.length
      ? or(eq(tasks.assigneeId, user.id), inArray(tasks.assignedTeamId, myTeamIds))!
      : eq(tasks.assigneeId, user.id);
    conds.push(mine);
  }
  if (status === "open") conds.push(inArray(tasks.status, ["todo", "doing"]));
  else if (status === "todo") conds.push(eq(tasks.status, "todo"));
  else if (status === "doing") conds.push(eq(tasks.status, "doing"));
  else if (status === "done") conds.push(eq(tasks.status, "done"));
  else if (status === "overdue") conds.push(inArray(tasks.status, ["todo", "doing"]), lt(tasks.dueAt, new Date()));

  const rows: Row[] = await db
    .select({
      id: tasks.id,
      title: tasks.title,
      description: tasks.description,
      status: tasks.status,
      priority: tasks.priority,
      type: tasks.type,
      dueAt: tasks.dueAt,
      snoozedUntil: tasks.snoozedUntil,
      source: tasks.source,
      sourceLabel: tasks.sourceLabel,
      recurrence: tasks.recurrence,
      assigneeId: tasks.assigneeId,
      assigneeName: users.name,
      assignedTeamId: tasks.assignedTeamId,
      teamName: teams.name,
      linkContactId: tasks.linkContactId,
      contactName: patients.name,
    })
    .from(tasks)
    .leftJoin(users, eq(tasks.assigneeId, users.id))
    .leftJoin(teams, eq(tasks.assignedTeamId, teams.id))
    .leftJoin(patients, eq(tasks.linkContactId, patients.id))
    .where(and(...conds))
    .orderBy(desc(tasks.createdAt));

  // Contagens de checklist e comentários para os cartões (uma consulta cada).
  const ids = rows.map((r) => r.id);
  const checkRows = ids.length ? await db.select({ taskId: taskChecklist.taskId, done: taskChecklist.done }).from(taskChecklist).where(inArray(taskChecklist.taskId, ids)) : [];
  const commentRows = ids.length ? await db.select({ taskId: taskComments.taskId }).from(taskComments).where(inArray(taskComments.taskId, ids)) : [];
  const checklist = new Map<string, { total: number; done: number }>();
  for (const c of checkRows) {
    const e = checklist.get(c.taskId) ?? { total: 0, done: 0 };
    e.total++; if (c.done) e.done++;
    checklist.set(c.taskId, e);
  }
  const comments = new Map<string, number>();
  for (const c of commentRows) comments.set(c.taskId, (comments.get(c.taskId) ?? 0) + 1);

  // Ordenação para a lista: atrasadas primeiro, depois prioridade, depois prazo.
  const now = new Date();
  const sorted = [...rows].sort((a, b) => {
    const ao = isOverdue(a.status, a.dueAt, now) ? 1 : 0;
    const bo = isOverdue(b.status, b.dueAt, now) ? 1 : 0;
    if (ao !== bo) return bo - ao;
    const ap = PRIORITY_ORDER[a.priority] ?? 1;
    const bp = PRIORITY_ORDER[b.priority] ?? 1;
    if (ap !== bp) return bp - ap;
    const ad = a.dueAt ? new Date(a.dueAt).getTime() : Infinity;
    const bd = b.dueAt ? new Date(b.dueAt).getTime() : Infinity;
    return ad - bd;
  });

  const overdueCount = rows.filter((r) => isOverdue(r.status, r.dueAt, now)).length;

  // Dados para o quick-add: colegas (só gestão atribui a outros) e clínicas.
  const teammates = manage
    ? await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.companyId, user.companyId), eq(users.active, true))).orderBy(users.name)
    : [];
  const teamList = manage
    ? await db.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.companyId, user.companyId)).orderBy(teams.name)
    : [];
  const clinicList = user.clinicId
    ? []
    : await db.select({ id: clinics.id, name: clinics.name }).from(clinics).where(eq(clinics.companyId, user.companyId)).orderBy(clinics.name);

  const qs = (over: Partial<{ view: string; status: string; layout: string }>) => {
    const p = new URLSearchParams({ view, status, layout, ...over });
    return `/tarefas?${p.toString()}`;
  };

  return (
    <div>
      <PageHeader title="Tarefas" subtitle="A rede de segurança do trabalho da clínica: nada combinado se perde, nada vence em silêncio.">
        <Link href={qs({ layout: layout === "board" ? "list" : "board" })} className="btn btn-outline">
          {layout === "board" ? "Ver em lista" : "Ver em quadro"}
        </Link>
      </PageHeader>

      {/* Quick-add */}
      <form action={createTask} className="card card-pad mb-5">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-[14rem] flex-1">
            <label className="label">Nova tarefa</label>
            <input name="title" required className="input" placeholder="Ex.: Retornar ligação para a paciente sobre o resultado" />
          </div>
          <div>
            <label className="label">Prazo</label>
            <input name="dueAt" type="datetime-local" className="input" />
          </div>
          <div>
            <label className="label">Prioridade</label>
            <select name="priority" defaultValue="normal" className="select">
              {Object.entries(taskPriorityLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Tipo</label>
            <select name="type" defaultValue="internal" className="select">
              {Object.entries(taskTypeLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          {manage ? (
            <div>
              <label className="label">Responsável</label>
              <select name="assigneeId" defaultValue={user.id} className="select">
                <option value="">Sem responsável</option>
                {teammates.map((m) => <option key={m.id} value={m.id}>{m.id === user.id ? `${m.name} (eu)` : m.name}</option>)}
                {teamList.length > 0 ? (
                  <optgroup label="Equipes">
                    {teamList.map((t) => <option key={t.id} value={`team:${t.id}`}>{t.name}</option>)}
                  </optgroup>
                ) : null}
              </select>
            </div>
          ) : null}
          {!user.clinicId ? (
            <div>
              <label className="label">Clínica</label>
              <select name="clinicId" required className="select">
                <option value="">— Clínica —</option>
                {clinicList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          ) : null}
          <button type="submit" className="btn btn-primary">Adicionar</button>
        </div>
      </form>

      {/* Visões My/Team + filtros de status */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {manage ? (
          <div className="flex gap-2">
            {(["my", "team"] as TaskView[]).map((v) => (
              <Link key={v} href={qs({ view: v })} className={`btn btn-sm ${view === v ? "btn-primary" : "btn-outline"}`}>{TASK_VIEW_LABEL[v]}</Link>
            ))}
          </div>
        ) : (
          <span className="badge badge-muted">{TASK_VIEW_LABEL.my}</span>
        )}
        <span className="mx-1 h-5 w-px bg-line" />
        {STATUS_FILTERS.map((f) => (
          <Link
            key={f.key}
            href={qs({ status: f.key })}
            className={`btn btn-sm ${status === f.key ? "btn-primary" : "btn-ghost"}`}
          >
            {f.label}
            {f.key === "overdue" && overdueCount > 0 ? <span className="ml-1 badge badge-danger">{overdueCount}</span> : null}
          </Link>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="empty">
          <IconCheck className="mx-auto h-8 w-8 text-faint" />
          <p className="mt-2 text-sm font-medium text-ink">Nenhuma tarefa por aqui</p>
          <p className="text-xs text-faint">Use o campo acima para criar a primeira. Tarefas também nascem de automações e de eventos clínicos.</p>
        </div>
      ) : layout === "board" ? (
        <Board rows={sorted} checklist={checklist} comments={comments} now={now} />
      ) : (
        <div className="space-y-3">
          {sorted.map((r) => (
            <TaskCard key={r.id} r={r} checklist={checklist.get(r.id)} comments={comments.get(r.id) ?? 0} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}

function Board({ rows, checklist, comments, now }: { rows: Row[]; checklist: Map<string, { total: number; done: number }>; comments: Map<string, number>; now: Date }) {
  const cols: { key: "todo" | "doing" | "done"; label: string }[] = [
    { key: "todo", label: "A fazer" },
    { key: "doing", label: "Em andamento" },
    { key: "done", label: "Concluídas" },
  ];
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
      {cols.map((col) => {
        const items = rows.filter((r) => r.status === col.key);
        return (
          <div key={col.key} className="rounded-xl border border-line bg-surface-2 p-3">
            <div className="mb-2 flex items-center justify-between px-1">
              <span className="text-sm font-semibold text-ink">{col.label}</span>
              <span className="badge badge-muted">{items.length}</span>
            </div>
            <div className="space-y-2">
              {items.map((r) => (
                <TaskCard key={r.id} r={r} checklist={checklist.get(r.id)} comments={comments.get(r.id) ?? 0} now={now} compact />
              ))}
              {items.length === 0 ? <p className="px-1 py-6 text-center text-xs text-faint">Vazio</p> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TaskCard({ r, checklist, comments, now, compact }: { r: Row; checklist?: { total: number; done: number }; comments: number; now: Date; compact?: boolean }) {
  const overdue = isOverdue(r.status, r.dueAt, now);
  const snoozed = isSnoozed(r.snoozedUntil, now);
  const due = dueLabel(r.dueAt, now);
  const done = r.status === "done";
  return (
    <div className={`card card-pad ${overdue ? "border-danger-50" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/tarefas/${r.id}`} className={`font-medium ${done ? "text-faint line-through" : "text-ink"} hover:underline`}>{r.title}</Link>
            {r.priority !== "normal" && r.priority !== "low" ? <span className={`badge ${taskPriorityBadge[r.priority]}`}>{taskPriorityLabel[r.priority]}</span> : null}
            {r.source !== "user" ? <span className={`badge ${taskSourceBadge[r.source] || "badge-muted"}`}>{taskSourceLabel[r.source]}</span> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
            <span className={`badge ${taskStatusBadge[r.status]}`}>{taskStatusLabel[r.status]}</span>
            <span>{taskTypeLabel[r.type]}</span>
            {r.dueAt ? <span className={overdue ? "font-semibold text-danger" : ""}><IconClock className="mr-0.5 inline h-3 w-3" />{due}</span> : null}
            {snoozed ? <span className="badge badge-muted">Adiada</span> : null}
            {r.teamName ? <span className="badge badge-info">{r.teamName}</span> : <span>{r.assigneeName ? r.assigneeName : "Sem responsável"}</span>}
            {r.contactName ? <Link href={`/pacientes/${r.linkContactId}`} className="text-brand hover:underline">{r.contactName}</Link> : null}
            {checklist && checklist.total > 0 ? <span>Checklist {checklist.done}/{checklist.total}</span> : null}
            {comments > 0 ? <span>{comments} coment.</span> : null}
            {r.recurrence !== "none" ? <span className="badge badge-info">Recorrente</span> : null}
          </div>
        </div>
        {!compact ? (
          <Link href={`/tarefas/${r.id}`} className="btn btn-sm btn-ghost shrink-0">Abrir <IconArrowRight className="h-4 w-4" /></Link>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {!done ? (
          <>
            <form action={completeTask}><input type="hidden" name="id" value={r.id} /><button className="btn btn-sm btn-outline"><IconCheck className="h-4 w-4" /> Concluir</button></form>
            {r.status === "todo" ? (
              <form action={setTaskStatus}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="status" value="doing" /><button className="btn btn-sm btn-ghost">Iniciar</button></form>
            ) : (
              <form action={setTaskStatus}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="status" value="todo" /><button className="btn btn-sm btn-ghost">Voltar p/ a fazer</button></form>
            )}
          </>
        ) : (
          <form action={reopenTask}><input type="hidden" name="id" value={r.id} /><button className="btn btn-sm btn-ghost">Reabrir</button></form>
        )}
      </div>
    </div>
  );
}
