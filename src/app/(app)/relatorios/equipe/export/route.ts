import { and, eq } from "drizzle-orm";
import { csvCell } from "@/lib/csv";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { tasks, appointments, users as usersTable } from "@/db/schema";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { saoPauloWallNow } from "@/lib/tz";
import { responseTimesByUser, formatResponseTime } from "@/lib/reports-server";
import { isOpenTask, isOverdue } from "@/lib/tasks";

// CSV de produtividade da equipe (spec 13.6/13.0): auditado, honrando período e
// clínica. Papéis de gestão (owner/admin/gerente) exportam o time; os demais só a
// própria linha. Tarefas pelo responsável; consultas pelo profissional.
const TEAM_ROLES = ["owner", "admin", "manager"];

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "tasks.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "tasks.view", detail: "Tentou exportar o relatório de produtividade sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const rangeP = url.searchParams.get("range") ?? undefined;
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, end } = rangeToDates(range);
  // appointments.startsAt é FLUTUANTE; limites de rangeToDates são UTC reais. Usa
  // limites de parede SÓ no filtro de consultas (mesma correção do INC514); as
  // tarefas (completedAt real) seguem com os limites reais.
  const apptStartF = start ? saoPauloWallNow(start) : null;
  const apptEndF = saoPauloWallNow(end);
  const now = new Date();
  const teamView = TEAM_ROLES.includes(user.role);
  const clinicFilter = user.clinicId ? null : clinicP || null;

  const taskConds = [tenantFilter(user, tasks.companyId, tasks.clinicId)];
  if (clinicFilter) taskConds.push(eq(tasks.clinicId, clinicFilter));
  const taskRows = await db.select({ assigneeId: tasks.assigneeId, status: tasks.status, dueAt: tasks.dueAt, completedAt: tasks.completedAt }).from(tasks).where(and(...taskConds));

  const apptConds = [tenantFilter(user, appointments.companyId, appointments.clinicId)];
  if (clinicFilter) apptConds.push(eq(appointments.clinicId, clinicFilter));
  const apptRows = await db.select({ doctorId: appointments.doctorId, status: appointments.status, startsAt: appointments.startsAt }).from(appointments).where(and(...apptConds));

  const everyone = await db.select({ id: usersTable.id, name: usersTable.name, role: usersTable.role, active: usersTable.active, clinicId: usersTable.clinicId }).from(usersTable).where(eq(usersTable.companyId, user.companyId));

  type Row = { id: string; name: string; active: boolean; done: number; open: number; overdue: number; appts: number; apptsDone: number; replies: number; avgSeconds: number };
  const agg = new Map<string, Row>();
  const seed = (id: string) => {
    if (!agg.has(id)) {
      const u = everyone.find((e) => e.id === id);
      agg.set(id, { id, name: u?.name ?? "Usuário removido", active: u?.active ?? false, done: 0, open: 0, overdue: 0, appts: 0, apptsDone: 0, replies: 0, avgSeconds: 0 });
    }
    return agg.get(id)!;
  };
  for (const t of taskRows) {
    if (!t.assigneeId) continue;
    if (!teamView && t.assigneeId !== user.id) continue;
    const p = seed(t.assigneeId);
    if (t.status === "done" && t.completedAt && (!start || new Date(t.completedAt) >= start) && new Date(t.completedAt) <= end) p.done += 1;
    if (isOpenTask(t.status)) { p.open += 1; if (isOverdue(t.status, t.dueAt, now)) p.overdue += 1; }
  }
  for (const a of apptRows) {
    if (!a.doctorId) continue;
    if (!teamView && a.doctorId !== user.id) continue;
    if (apptStartF && new Date(a.startsAt) < apptStartF) continue;
    if (new Date(a.startsAt) > apptEndF) continue;
    const p = seed(a.doctorId);
    p.appts += 1;
    if (a.status === "done") p.apptsDone += 1;
  }

  const respStats = await responseTimesByUser(user, { start, end, clinicFilter });
  for (const [userId, s] of respStats) {
    if (!teamView && userId !== user.id) continue;
    const p = seed(userId);
    p.replies = s.replies;
    p.avgSeconds = s.avgSeconds;
  }

  let rows: Row[];
  if (teamView) {
    for (const u of everyone) {
      if (clinicFilter && u.clinicId && u.clinicId !== clinicFilter) continue;
      if (user.clinicId && u.clinicId && u.clinicId !== user.clinicId) continue;
      if (u.active) seed(u.id);
    }
    rows = [...agg.values()].filter((p) => p.active || p.done || p.open || p.overdue || p.appts || p.replies);
    rows.sort((a, b) => b.done + b.appts - (a.done + a.appts) || b.overdue - a.overdue);
  } else {
    rows = [seed(user.id)];
  }

  const lines: string[] = [["Pessoa", "Situação", "Tarefas concluídas", "Em aberto", "Atrasadas", "Respondidas", "Tempo médio 1ª resposta", "Consultas", "Consultas concluídas"].map(csvCell).join(";")];
  lines.unshift(["Período: " + rangeLabel(range), "", "", "", "", "", "", "", ""].map(csvCell).join(";"));
  for (const p of rows) {
    lines.push([p.name, p.active ? "ativo" : "inativo", p.done, p.open, p.overdue, p.replies, p.replies ? formatResponseTime(p.avgSeconds) : "—", p.appts, p.apptsDone].map(csvCell).join(";"));
  }

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "equipe-produtividade", detail: `Exportou a produtividade da equipe (CSV, ${rangeLabel(range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="produtividade-equipe.csv"' },
  });
}
