import Link from "next/link";
import { and, desc, eq, inArray, isNull, lt, lte, or, type SQL } from "drizzle-orm";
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
import { SubmitButton } from "@/components/ui/SubmitButton";
import TaskForm from "@/components/TaskForm";
import LinkPending from "@/components/ui/LinkPending";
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
  searchParams: Promise<{ view?: string; status?: string; layout?: string; pg?: string }>;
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

  // baseConds = escopo da visão (tenant + my/team), SEM o filtro de status; é o que
  // a contagem de atrasadas usa para não depender do chip selecionado (ver abaixo).
  const baseConds: SQL[] = [tenantFilter(user, tasks.companyId, tasks.clinicId)];
  if (view === "my") {
    const mine = myTeamIds.length
      ? or(eq(tasks.assigneeId, user.id), inArray(tasks.assignedTeamId, myTeamIds))!
      : eq(tasks.assigneeId, user.id);
    baseConds.push(mine);
  }
  const conds: SQL[] = [...baseConds];
  // No quadro, as COLUNAS já são a separação por status (A fazer / Em andamento /
  // Concluídas); aplicar o filtro de status aqui esvaziaria colunas de forma
  // confusa (ex.: filtro "Em aberto" deixaria "Concluídas" sempre vazia). Então
  // o chip de status só filtra a consulta na visão em lista.
  if (layout === "board") {
    // sem filtro de status: o quadro carrega todas as colunas
  } else if (status === "open") conds.push(inArray(tasks.status, ["todo", "doing"]));
  else if (status === "todo") conds.push(eq(tasks.status, "todo"));
  else if (status === "doing") conds.push(eq(tasks.status, "doing"));
  else if (status === "done") conds.push(eq(tasks.status, "done"));
  else if (status === "overdue") {
    // Uma tarefa ADIADA (snoozedUntil no futuro) foi deliberadamente deixada
    // para depois — não deve contar como atrasada até o adiamento vencer.
    const ref = new Date();
    conds.push(
      inArray(tasks.status, ["todo", "doing"]),
      lt(tasks.dueAt, ref),
      or(isNull(tasks.snoozedUntil), lte(tasks.snoozedUntil, ref))!,
    );
  }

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
  // Atrasada "de verdade" = vencida E não adiada; uma tarefa adiada não sobe ao
  // topo nem entra na contagem de atrasadas (coerente com o filtro acima).
  const effectiveOverdue = (r: Row) => isOverdue(r.status, r.dueAt, now) && !isSnoozed(r.snoozedUntil, now);
  const sorted = [...rows].sort((a, b) => {
    const ao = effectiveOverdue(a) ? 1 : 0;
    const bo = effectiveOverdue(b) ? 1 : 0;
    if (ao !== bo) return bo - ao;
    const ap = PRIORITY_ORDER[a.priority] ?? 1;
    const bp = PRIORITY_ORDER[b.priority] ?? 1;
    if (ap !== bp) return bp - ap;
    const ad = a.dueAt ? new Date(a.dueAt).getTime() : Infinity;
    const bd = b.dueAt ? new Date(b.dueAt).getTime() : Infinity;
    return ad - bd;
  });

  // Selo "Atrasadas" do chip: precisa ser independente do filtro de status atual.
  // Antes contava sobre `rows` (já recortado pelo chip), então em "Concluídas" o
  // selo zerava e em "A fazer"/"Em andamento" subcontava (perdia as atrasadas do
  // outro status) — mentindo sobre quantas atrasadas existem. Conta sobre o escopo
  // da visão (my/team), com o MESMO predicado dia-em-SP + adiamento da renderização.
  // Só no layout em lista (no quadro os chips ficam ocultos, então nem é exibido).
  let overdueCount = 0;
  if (layout !== "board") {
    const openForOverdue = await db
      .select({ status: tasks.status, dueAt: tasks.dueAt, snoozedUntil: tasks.snoozedUntil })
      .from(tasks)
      .where(and(...baseConds, inArray(tasks.status, ["todo", "doing"])));
    overdueCount = openForOverdue.filter((r) => isOverdue(r.status, r.dueAt, now) && !isSnoozed(r.snoozedUntil, now)).length;
  }

  // Paginação só da visão em lista (o quadro precisa de todas as linhas por coluna).
  const PAGE_SIZE = 25;
  const listPageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE));
  const listPage = Math.min(Math.max(1, Number(sp.pg) || 1), listPageCount);
  const pageSorted = layout === "list" ? sorted.slice((listPage - 1) * PAGE_SIZE, listPage * PAGE_SIZE) : sorted;
  const listFrom = sorted.length === 0 ? 0 : (listPage - 1) * PAGE_SIZE + 1;
  const listTo = Math.min(listPage * PAGE_SIZE, sorted.length);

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
  // Link de paginação: preserva view/status/layout e só mexe no pg.
  const pageHref = (n: number) => {
    const p = new URLSearchParams({ view, status, layout });
    if (n > 1) p.set("pg", String(n));
    return `/tarefas?${p.toString()}`;
  };

  return (
    <div className="stagger">
      <PageHeader Icon={IconCheck} iconColor="#059669" title="Tarefas" subtitle="A rede de segurança do trabalho da clínica: nada combinado se perde, nada vence em silêncio.">
        <Link href={qs({ layout: layout === "board" ? "list" : "board" })} className="btn btn-outline">
          {layout === "board" ? "Ver em lista" : "Ver em quadro"}<LinkPending />
        </Link>
      </PageHeader>

      {/* Quick-add */}
      <TaskForm
        action={createTask}
        manage={manage}
        teammates={teammates}
        teamList={teamList}
        userId={user.id}
        showClinic={!user.clinicId}
        clinicList={clinicList}
      />

      {/* Visão My/Team: abas de visão (estilo navegador), em sua própria faixa. */}
      {manage ? (
        <div className="vtabs mb-3" role="tablist" aria-label="Visão das tarefas">
          {(["my", "team"] as TaskView[]).map((v) => (
            <Link key={v} href={qs({ view: v })} role="tab" aria-selected={view === v} aria-current={view === v || undefined} className="vtab">{TASK_VIEW_LABEL[v]}{view === v ? null : <LinkPending />}</Link>
          ))}
        </div>
      ) : (
        <div className="mb-3"><span className="badge badge-muted">{TASK_VIEW_LABEL.my}</span></div>
      )}
      {/* Filtros de status (chips): papel diferente das abas de visão acima.
          Ocultos no quadro, onde as colunas já representam os status. */}
      {layout === "board" ? null : (
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {STATUS_FILTERS.map((f) => (
          <Link
            key={f.key}
            href={qs({ status: f.key })}
            aria-current={status === f.key || undefined}
            className="chip"
          >
            {f.label}
            {f.key === "overdue" && overdueCount > 0 ? <span className="ml-1 badge badge-danger">{overdueCount}</span> : null}
            {status === f.key ? null : <LinkPending />}
          </Link>
        ))}
      </div>
      )}

      {rows.length === 0 ? (
        // Vazio ciente de filtro (como pacientes/financeiro/funil): um filtro
        // não-padrão zerado não pode dizer "nenhuma tarefa, crie a primeira" (o
        // usuário pode ter muitas, só nenhuma neste recorte) nem virar beco sem
        // saída. "team" só filtra em gestão; no quadro o status é ignorado (as
        // colunas são o status), então só conta como filtro na lista.
        (() => {
          const filtered = view === "team" || (layout === "list" && status !== "open");
          const clearHref = layout === "board" ? "/tarefas?layout=board" : "/tarefas";
          return (
            <div className="empty">
              <IconCheck className="mx-auto h-8 w-8 text-faint" />
              {filtered ? (
                <>
                  <p className="mt-2 text-sm font-medium text-ink">Nenhuma tarefa neste filtro</p>
                  <p className="text-xs text-faint">Nenhuma tarefa corresponde ao recorte atual. Ajuste os filtros acima ou volte à visão padrão.</p>
                  <Link href={clearHref} className="btn btn-sm btn-outline mt-3" data-tasks-clear>Limpar filtros<LinkPending /></Link>
                </>
              ) : (
                <>
                  <p className="mt-2 text-sm font-medium text-ink">Nenhuma tarefa por aqui</p>
                  <p className="text-xs text-faint">Use o campo acima para criar a primeira. Tarefas também nascem de automações e de eventos clínicos.</p>
                </>
              )}
            </div>
          );
        })()
      ) : layout === "board" ? (
        <Board rows={sorted} checklist={checklist} comments={comments} now={now} />
      ) : (
        <>
          {sorted.length > PAGE_SIZE ? (
            <div className="mb-2 flex items-center justify-end">
              <span className="text-xs text-faint" data-tasks-range>{listFrom}–{listTo} de {sorted.length}</span>
            </div>
          ) : null}
          <div className="stagger-cards space-y-3" data-tasks-list>
            {pageSorted.map((r) => (
              <TaskCard key={r.id} r={r} checklist={checklist.get(r.id)} comments={comments.get(r.id) ?? 0} now={now} />
            ))}
          </div>
          {listPageCount > 1 ? (
            <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Paginação de tarefas" data-tasks-pagination>
              {listPage > 1 ? (
                <Link href={pageHref(listPage - 1)} className="btn btn-sm btn-outline" data-page-prev>Anteriores<LinkPending /></Link>
              ) : <span />}
              <span className="text-xs text-faint">Página {listPage} de {listPageCount}</span>
              {listPage < listPageCount ? (
                <Link href={pageHref(listPage + 1)} className="btn btn-sm btn-outline" data-page-next>Próximas<LinkPending /></Link>
              ) : <span />}
            </nav>
          ) : null}
        </>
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
            <div className="stagger-cards space-y-2">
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
  const snoozed = isSnoozed(r.snoozedUntil, now);
  // Enquanto adiada, não aplica o alarme visual de atraso (borda/vermelho) — a
  // tarefa foi deixada para depois de propósito; mostra só o selo "Adiada".
  const overdue = isOverdue(r.status, r.dueAt, now) && !snoozed;
  const due = dueLabel(r.dueAt, now);
  const done = r.status === "done";
  return (
    <div className={`card card-pad ${overdue ? "border-danger-50" : ""}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={`/tarefas/${r.id}`} className={done ? "rounded font-medium text-faint line-through transition-colors hover:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand" : "link font-semibold"}>{r.title}</Link>
            {r.priority !== "normal" && r.priority !== "low" ? <span className={`badge ${taskPriorityBadge[r.priority]}`}>{taskPriorityLabel[r.priority]}</span> : null}
            {r.source !== "user" ? <span className={`badge ${taskSourceBadge[r.source] || "badge-muted"}`}>{taskSourceLabel[r.source]}</span> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-faint">
            <span className={`badge ${taskStatusBadge[r.status]}`}>{taskStatusLabel[r.status]}</span>
            <span>{taskTypeLabel[r.type]}</span>
            {r.dueAt ? <span className={overdue ? "font-semibold text-danger" : ""}><IconClock className="mr-0.5 inline h-3 w-3" />{due}</span> : null}
            {snoozed ? <span className="badge badge-muted">Adiada</span> : null}
            {r.teamName ? <span className="badge badge-info">{r.teamName}</span> : <span>{r.assigneeName ? r.assigneeName : "Sem responsável"}</span>}
            {r.contactName ? <Link href={`/pacientes/${r.linkContactId}`} className="link">{r.contactName}</Link> : null}
            {checklist && checklist.total > 0 ? <span>Checklist {checklist.done}/{checklist.total}</span> : null}
            {comments > 0 ? <span>{comments} coment.</span> : null}
            {r.recurrence !== "none" ? <span className="badge badge-info">Recorrente</span> : null}
          </div>
        </div>
        {!compact ? (
          <Link href={`/tarefas/${r.id}`} className="btn btn-sm btn-outline shrink-0">Abrir <IconArrowRight className="h-4 w-4" /></Link>
        ) : null}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        {!done ? (
          <>
            <form action={completeTask}><input type="hidden" name="id" value={r.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Concluindo..."><IconCheck className="h-4 w-4" /> Concluir</SubmitButton></form>
            {r.status === "todo" ? (
              <form action={setTaskStatus}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="status" value="doing" /><SubmitButton className="btn btn-sm btn-outline">Iniciar</SubmitButton></form>
            ) : (
              <form action={setTaskStatus}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="status" value="todo" /><SubmitButton className="btn btn-sm btn-outline">Voltar p/ a fazer</SubmitButton></form>
            )}
          </>
        ) : (
          <form action={reopenTask}><input type="hidden" name="id" value={r.id} /><SubmitButton className="btn btn-sm btn-outline">Reabrir</SubmitButton></form>
        )}
      </div>
    </div>
  );
}
