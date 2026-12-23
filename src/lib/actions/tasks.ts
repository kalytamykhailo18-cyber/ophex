"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import {
  tasks,
  taskChecklist,
  taskComments,
  taskWatchers,
  taskActivity,
  users,
  patients,
  clinics,
  teams,
  teamMembers,
} from "@/db/schema";
import { requireUser, assertCap, tenantFilter, assertClinicInScope } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { emitNotification } from "@/lib/notify";
import {
  isOpenTask,
  advanceDueBy,
  extractMentions,
  canManageTeamTasks,
  taskPriorityLabel,
  taskStatusLabel,
} from "@/lib/tasks";
import type { CurrentUser } from "@/lib/auth";
import type { TaskPriority, TaskStatus, TaskType, TaskRecurrence } from "@/db/schema";

const TASKS = "tasks.view" as const;

const PRIORITIES: TaskPriority[] = ["low", "normal", "high", "urgent"];
const TYPES: TaskType[] = ["callback", "follow_up", "document", "result_review", "internal"];
const RECURRENCES: TaskRecurrence[] = ["none", "weekly", "monthly"];

// --- helpers internos (NÃO exportar: este arquivo é "use server") -----------

function revalidateTasks(id?: string) {
  revalidatePath("/tarefas");
  if (id) revalidatePath(`/tarefas/${id}`);
}

function actor(user: CurrentUser) {
  return { id: user.id, name: user.name, companyId: user.companyId };
}

async function logTask(taskId: string, actorName: string, action: string, detail?: string) {
  await db.insert(taskActivity).values({ taskId, actorName, action, detail: detail ?? null });
}

// Converte o valor de um <input type="datetime-local"> ou date em Date | null.
// Datas sem hora caem no fim do dia, para "vence hoje" não nascer atrasada.
function parseDue(raw: string): Date | null {
  const v = String(raw || "").trim();
  if (!v) return null;
  const withTime = /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59` : v;
  const d = new Date(withTime);
  return Number.isNaN(d.getTime()) ? null : d;
}

function normPriority(raw: string): TaskPriority {
  return PRIORITIES.includes(raw as TaskPriority) ? (raw as TaskPriority) : "normal";
}
function normType(raw: string): TaskType {
  return TYPES.includes(raw as TaskType) ? (raw as TaskType) : "internal";
}
function normRecurrence(raw: string): TaskRecurrence {
  return RECURRENCES.includes(raw as TaskRecurrence) ? (raw as TaskRecurrence) : "none";
}

// Resolve a clínica da tarefa: a do usuário quando fixa; senão a informada,
// validada como da própria empresa e no escopo.
async function resolveClinic(user: CurrentUser, formClinicId: string): Promise<string | null> {
  if (user.clinicId) return user.clinicId;
  const id = formClinicId || "";
  if (!id) return null;
  const rows = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(and(eq(clinics.id, id), eq(clinics.companyId, user.companyId)))
    .limit(1);
  if (!rows[0] || !assertClinicInScope(user, id)) return null;
  return id;
}

// Resolve o responsável: quem não é gestão só atribui a si mesmo; gestão pode
// atribuir a qualquer colega ativo da própria empresa (ou deixar sem responsável).
async function resolveAssignee(user: CurrentUser, raw: string): Promise<string | null> {
  const manage = canManageTeamTasks(user.role);
  const id = String(raw || "").trim();
  if (!manage) return user.id; // não-gestão: sempre a si mesmo
  if (!id) return null; // gestão pode deixar sem responsável
  if (id === user.id) return user.id;
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, id), eq(users.companyId, user.companyId), eq(users.active, true)))
    .limit(1);
  return rows[0]?.id ?? null;
}

// Resolve uma equipe responsável a partir do valor "team:<id>" do seletor.
// Só gestão pode atribuir a uma equipe; valida que a equipe é da empresa.
async function resolveTeam(user: CurrentUser, raw: string): Promise<string | null> {
  if (!canManageTeamTasks(user.role)) return null;
  const id = String(raw || "").trim();
  if (!id.startsWith("team:")) return null;
  const teamId = id.slice(5);
  const rows = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, teamId), eq(teams.companyId, user.companyId))).limit(1);
  return rows[0]?.id ?? null;
}

// Quem deve ser avisado de uma atribuição: a pessoa responsável, ou — quando a
// tarefa cai numa fila de equipe — cada membro da equipe. Nunca avisa quem fez a
// atribuição (não faz sentido avisar a si mesmo). Escopo de empresa sempre.
async function assignmentRecipients(
  companyId: string,
  actorId: string,
  assigneeId: string | null,
  assignedTeamId: string | null,
): Promise<string[]> {
  let ids: string[] = [];
  if (assignedTeamId) {
    const rows = await db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(and(eq(teamMembers.companyId, companyId), eq(teamMembers.teamId, assignedTeamId)));
    ids = rows.map((r) => r.userId);
  } else if (assigneeId) {
    ids = [assigneeId];
  }
  return [...new Set(ids)].filter((id) => id !== actorId);
}

// Dispara o aviso "tarefa atribuída" aos responsáveis (pessoa ou fila de equipe).
// A dedupeKey inclui o alvo atribuído, então reatribuir gera um aviso novo para
// quem passou a ser responsável, sem repetir para quem já havia sido avisado.
async function notifyAssignment(
  user: CurrentUser,
  task: { id: string; title: string; clinicId: string | null },
  assigneeId: string | null,
  assignedTeamId: string | null,
): Promise<void> {
  const recipients = await assignmentRecipients(user.companyId, user.id, assigneeId, assignedTeamId);
  const target = assignedTeamId ? `team:${assignedTeamId}` : assigneeId;
  if (!target) return;
  for (const uid of recipients) {
    await emitNotification({
      userId: uid,
      companyId: user.companyId,
      clinicId: task.clinicId,
      event: "task_assigned",
      title: "Tarefa atribuída a você",
      body: task.title,
      href: `/tarefas/${task.id}`,
      entityType: "task",
      entityId: task.id,
      dedupeKey: `task_assigned:${task.id}:${target}`,
    });
  }
}

// Valida que um paciente informado como contexto pertence ao escopo (senão, solta o vínculo).
async function validContact(user: CurrentUser, raw: string): Promise<string | null> {
  const id = String(raw || "").trim();
  if (!id) return null;
  const rows = await db
    .select({ id: patients.id })
    .from(patients)
    .where(and(eq(patients.id, id), tenantFilter(user, patients.companyId, patients.clinicId)))
    .limit(1);
  return rows[0]?.id ?? null;
}

// Carrega uma tarefa no escopo do inquilino E visível ao usuário:
// gestão vê tudo da clínica em escopo; os demais só o que lhes toca
// (responsável, criador ou observador). Devolve null se não pode ver/agir.
async function loadVisibleTask(user: CurrentUser, id: string) {
  if (!id) return null;
  const rows = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.id, id), tenantFilter(user, tasks.companyId, tasks.clinicId)))
    .limit(1);
  const t = rows[0];
  if (!t) return null;
  if (canManageTeamTasks(user.role)) return t;
  if (t.assigneeId === user.id || t.createdBy === user.id) return t;
  const watch = await db
    .select({ id: taskWatchers.id })
    .from(taskWatchers)
    .where(and(eq(taskWatchers.taskId, id), eq(taskWatchers.userId, user.id)))
    .limit(1);
  return watch[0] ? t : null;
}

// Converte @menções de um comentário em observadores da tarefa (colegas da empresa).
async function addMentionWatchers(user: CurrentUser, taskId: string, body: string): Promise<string[]> {
  const mentions = extractMentions(body);
  if (mentions.length === 0) return [];
  const company = await db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(and(eq(users.companyId, user.companyId), eq(users.active, true)));
  const added: string[] = [];
  for (const m of mentions) {
    const hit = company.find(
      (u) => u.name.toLowerCase().split(/\s+/)[0] === m || u.email.toLowerCase().split("@")[0] === m,
    );
    if (!hit) continue;
    const exists = await db
      .select({ id: taskWatchers.id })
      .from(taskWatchers)
      .where(and(eq(taskWatchers.taskId, taskId), eq(taskWatchers.userId, hit.id)))
      .limit(1);
    if (!exists[0]) {
      await db.insert(taskWatchers).values({ taskId, userId: hit.id });
      added.push(hit.name);
    }
  }
  return added;
}

// --- ações ------------------------------------------------------------------

export async function createTask(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const title = String(formData.get("title") ?? "").trim();
  if (!title) return;
  const description = String(formData.get("description") ?? "").trim() || null;
  const priority = normPriority(String(formData.get("priority") ?? ""));
  const type = normType(String(formData.get("type") ?? ""));
  const recurrence = normRecurrence(String(formData.get("recurrence") ?? ""));
  const dueAt = parseDue(String(formData.get("dueAt") ?? ""));
  const clinicId = await resolveClinic(user, String(formData.get("clinicId") ?? ""));
  if (!clinicId) return;
  const rawAssignee = String(formData.get("assigneeId") ?? "");
  const assignedTeamId = await resolveTeam(user, rawAssignee);
  const assigneeId = assignedTeamId ? null : await resolveAssignee(user, rawAssignee);
  const linkContactId = await validContact(user, String(formData.get("linkContactId") ?? ""));

  const [created] = await db
    .insert(tasks)
    .values({
      companyId: user.companyId,
      clinicId,
      title,
      description,
      priority,
      type,
      recurrence,
      dueAt,
      assigneeId,
      assignedTeamId,
      createdBy: user.id,
      source: "user",
      sourceLabel: user.name,
      linkContactId,
    })
    .returning({ id: tasks.id });

  // O criador acompanha a tarefa por padrão; o responsável também, se for outro.
  await db.insert(taskWatchers).values({ taskId: created.id, userId: user.id }).onConflictDoNothing();
  if (assigneeId && assigneeId !== user.id) {
    await db.insert(taskWatchers).values({ taskId: created.id, userId: assigneeId }).onConflictDoNothing();
  }
  await logTask(created.id, user.name, "created", "Tarefa criada");
  await notifyAssignment(user, { id: created.id, title, clinicId }, assigneeId, assignedTeamId);
  await logAudit(actor(user), { action: "task.create", targetType: "task", targetId: created.id, targetLabel: title, detail: `Criou a tarefa "${title}"` });
  revalidateTasks(created.id);
}

export async function completeTask(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const t = await loadVisibleTask(user, id);
  if (!t || !isOpenTask(t.status)) return;

  await db.update(tasks).set({ status: "done", completedAt: new Date(), completedBy: user.id, updatedAt: new Date() }).where(eq(tasks.id, id));
  await logTask(id, user.name, "completed", "Tarefa concluída");

  // Recorrência: ao concluir, gera a PRÓXIMA instância (uma por vez), avançando
  // o prazo a partir do prazo atual (ou de agora, se não havia prazo).
  if (t.recurrence !== "none") {
    const base = t.dueAt ? new Date(t.dueAt) : new Date();
    const nextDue = advanceDueBy(base, t.recurrence);
    const [next] = await db
      .insert(tasks)
      .values({
        companyId: t.companyId,
        clinicId: t.clinicId,
        title: t.title,
        description: t.description,
        priority: t.priority,
        type: t.type,
        recurrence: t.recurrence,
        dueAt: nextDue,
        assigneeId: t.assigneeId,
        createdBy: user.id,
        source: t.source,
        sourceLabel: t.sourceLabel,
        linkContactId: t.linkContactId,
        linkAppointmentId: t.linkAppointmentId,
        linkPaymentId: t.linkPaymentId,
        linkConversationId: t.linkConversationId,
      })
      .returning({ id: tasks.id });
    await logTask(next.id, user.name, "created", "Gerada pela recorrência da tarefa anterior");
    await logTask(id, user.name, "recurred", "Próxima ocorrência gerada");
  }
  await logAudit(actor(user), { action: "task.complete", targetType: "task", targetId: id, targetLabel: t.title, detail: `Concluiu a tarefa "${t.title}"` });
  revalidateTasks(id);
}

export async function reopenTask(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const t = await loadVisibleTask(user, id);
  if (!t || t.status !== "done") return;
  await db.update(tasks).set({ status: "todo", completedAt: null, completedBy: null, updatedAt: new Date() }).where(eq(tasks.id, id));
  await logTask(id, user.name, "reopened", "Tarefa reaberta");
  await logAudit(actor(user), { action: "task.reopen", targetType: "task", targetId: id, targetLabel: t.title, detail: `Reabriu a tarefa "${t.title}"` });
  revalidateTasks(id);
}

// Move no quadro (todo/doing/done). "done" passa pela conclusão (recorrência).
export async function setTaskStatus(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const status = String(formData.get("status") ?? "") as TaskStatus;
  if (!["todo", "doing", "done"].includes(status)) return;
  if (status === "done") return completeTask(formData);
  const t = await loadVisibleTask(user, id);
  if (!t || t.status === status) return;
  const reopening = t.status === "done";
  await db.update(tasks).set({ status, completedAt: reopening ? null : t.completedAt, completedBy: reopening ? null : t.completedBy, updatedAt: new Date() }).where(eq(tasks.id, id));
  await logTask(id, user.name, "status", `Status: ${taskStatusLabel[status] ?? status}`);
  await logAudit(actor(user), { action: "task.status", targetType: "task", targetId: id, targetLabel: t.title, detail: `Mudou o status para ${taskStatusLabel[status] ?? status}` });
  revalidateTasks(id);
}

// Reatribuir. Só gestão atribui a outros; os demais só a si mesmos.
export async function assignTask(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const t = await loadVisibleTask(user, id);
  if (!t) return;
  const rawAssignee = String(formData.get("assigneeId") ?? "");
  const assignedTeamId = await resolveTeam(user, rawAssignee);
  const assigneeId = assignedTeamId ? null : await resolveAssignee(user, rawAssignee);
  if (assigneeId === t.assigneeId && assignedTeamId === (t.assignedTeamId ?? null)) return;
  await db.update(tasks).set({ assigneeId, assignedTeamId, updatedAt: new Date() }).where(eq(tasks.id, id));
  let who = "Sem responsável";
  if (assignedTeamId) {
    const rows = await db.select({ name: teams.name }).from(teams).where(eq(teams.id, assignedTeamId)).limit(1);
    who = `Equipe ${rows[0]?.name ?? ""}`.trim();
  } else if (assigneeId) {
    const rows = await db.select({ name: users.name }).from(users).where(eq(users.id, assigneeId)).limit(1);
    who = rows[0]?.name ?? "colega";
    await db.insert(taskWatchers).values({ taskId: id, userId: assigneeId }).onConflictDoNothing();
  }
  await notifyAssignment(user, { id, title: t.title, clinicId: t.clinicId }, assigneeId, assignedTeamId);
  await logTask(id, user.name, "assigned", `Responsável: ${who}`);
  await logAudit(actor(user), { action: "task.assign", targetType: "task", targetId: id, targetLabel: t.title, detail: `Atribuiu a tarefa a ${who}` });
  revalidateTasks(id);
}

export async function setTaskPriority(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const t = await loadVisibleTask(user, id);
  if (!t) return;
  const priority = normPriority(String(formData.get("priority") ?? ""));
  if (priority === t.priority) return;
  await db.update(tasks).set({ priority, updatedAt: new Date() }).where(eq(tasks.id, id));
  await logTask(id, user.name, "priority", `Prioridade: ${taskPriorityLabel[priority]}`);
  revalidateTasks(id);
}

export async function setTaskDue(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const t = await loadVisibleTask(user, id);
  if (!t) return;
  const dueAt = parseDue(String(formData.get("dueAt") ?? ""));
  await db.update(tasks).set({ dueAt, updatedAt: new Date() }).where(eq(tasks.id, id));
  await logTask(id, user.name, "due", dueAt ? `Prazo definido` : "Prazo removido");
  revalidateTasks(id);
}

// Soneca: adia a visibilidade "para hoje" sem mexer no prazo (nada vence em silêncio).
export async function snoozeTask(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const t = await loadVisibleTask(user, id);
  if (!t || !isOpenTask(t.status)) return;
  const until = parseDue(String(formData.get("until") ?? ""));
  if (!until) return;
  await db.update(tasks).set({ snoozedUntil: until, updatedAt: new Date() }).where(eq(tasks.id, id));
  await logTask(id, user.name, "snoozed", "Tarefa adiada (soneca)");
  revalidateTasks(id);
}

export async function updateTask(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const t = await loadVisibleTask(user, id);
  if (!t) return;
  const title = String(formData.get("title") ?? "").trim();
  if (!title) return;
  const description = String(formData.get("description") ?? "").trim() || null;
  const type = normType(String(formData.get("type") ?? ""));
  const recurrence = normRecurrence(String(formData.get("recurrence") ?? ""));
  await db.update(tasks).set({ title, description, type, recurrence, updatedAt: new Date() }).where(eq(tasks.id, id));
  await logTask(id, user.name, "edited", "Detalhes atualizados");
  await logAudit(actor(user), { action: "task.update", targetType: "task", targetId: id, targetLabel: title, detail: `Atualizou a tarefa "${title}"` });
  revalidateTasks(id);
}

export async function deleteTask(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const id = String(formData.get("id") ?? "");
  const t = await loadVisibleTask(user, id);
  // Só gestão ou o criador podem excluir (os demais concluem/arquivam).
  if (!t || !(canManageTeamTasks(user.role) || t.createdBy === user.id)) return;
  await db.delete(tasks).where(eq(tasks.id, id));
  await logAudit(actor(user), { action: "task.delete", targetType: "task", targetId: id, targetLabel: t.title, detail: `Excluiu a tarefa "${t.title}"` });
  revalidatePath("/tarefas");
  // Exclusão a partir da tela da própria tarefa: volta para a lista (a tela de
  // detalhe deixaria de existir). O botão confirma antes via ConfirmFormButton.
  redirect("/tarefas");
}

// --- checklist ---------------------------------------------------------------

export async function addChecklistItem(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const taskId = String(formData.get("taskId") ?? "");
  const label = String(formData.get("label") ?? "").trim();
  const t = await loadVisibleTask(user, taskId);
  if (!t || !label) return;
  const existing = await db.select({ id: taskChecklist.id }).from(taskChecklist).where(eq(taskChecklist.taskId, taskId));
  await db.insert(taskChecklist).values({ taskId, label, position: existing.length });
  await logTask(taskId, user.name, "checklist", `Item adicionado: ${label}`);
  revalidateTasks(taskId);
}

export async function toggleChecklistItem(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const itemId = String(formData.get("itemId") ?? "");
  const rows = await db.select().from(taskChecklist).where(eq(taskChecklist.id, itemId)).limit(1);
  const item = rows[0];
  if (!item) return;
  const t = await loadVisibleTask(user, item.taskId);
  if (!t) return;
  await db.update(taskChecklist).set({ done: !item.done }).where(eq(taskChecklist.id, itemId));
  revalidateTasks(item.taskId);
}

export async function deleteChecklistItem(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const itemId = String(formData.get("itemId") ?? "");
  const rows = await db.select({ taskId: taskChecklist.taskId }).from(taskChecklist).where(eq(taskChecklist.id, itemId)).limit(1);
  if (!rows[0]) return;
  const t = await loadVisibleTask(user, rows[0].taskId);
  if (!t) return;
  await db.delete(taskChecklist).where(eq(taskChecklist.id, itemId));
  revalidateTasks(rows[0].taskId);
}

// --- comentários (@menções viram observadores) ------------------------------

export async function addComment(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const taskId = String(formData.get("taskId") ?? "");
  const body = String(formData.get("body") ?? "").trim();
  const t = await loadVisibleTask(user, taskId);
  if (!t || !body) return;
  await db.insert(taskComments).values({ taskId, authorId: user.id, authorName: user.name, body });
  const added = await addMentionWatchers(user, taskId, body);
  await logTask(taskId, user.name, "comment", added.length ? `Comentou e mencionou ${added.join(", ")}` : "Comentou");
  revalidateTasks(taskId);
}

// Entrar/sair como observador da tarefa.
export async function toggleWatch(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, TASKS);
  const taskId = String(formData.get("taskId") ?? "");
  const t = await loadVisibleTask(user, taskId);
  if (!t) return;
  const existing = await db.select({ id: taskWatchers.id }).from(taskWatchers).where(and(eq(taskWatchers.taskId, taskId), eq(taskWatchers.userId, user.id))).limit(1);
  if (existing[0]) await db.delete(taskWatchers).where(eq(taskWatchers.id, existing[0].id));
  else await db.insert(taskWatchers).values({ taskId, userId: user.id });
  revalidateTasks(taskId);
}
