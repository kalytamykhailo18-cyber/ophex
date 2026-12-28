import Link from "next/link";
import FilterLink from "@/components/relatorios/FilterLink";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { tasks, appointments, users as usersTable, clinics as clinicsTable } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { recordRecent, responseTimesByUser, formatResponseTime } from "@/lib/reports-server";
import { rangeToDates, rangeLabel, isRange, reportHref } from "@/lib/reports";
import { saoPauloWallNow } from "@/lib/tz";
import { isOpenTask, isOverdue } from "@/lib/tasks";
import PageHeader from "@/components/PageHeader";
import { IconArrowRight } from "@/components/icons";

export const metadata = { title: "Produtividade da equipe" };
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0);

// Papéis que enxergam o time inteiro (13.6). Os demais (médico, secretária) só a
// própria produtividade — enquadramento de operação, não vigilância.
const TEAM_ROLES = ["owner", "admin", "manager"];

type SP = { range?: string; clinic?: string };
type PersonRow = {
  id: string;
  name: string;
  role: string;
  active: boolean;
  done: number; // tarefas concluídas no período (pelo responsável)
  open: number; // tarefas em aberto (agora)
  overdue: number; // em aberto e atrasadas (agora)
  appts: number; // consultas atendidas no período (como profissional)
  apptsDone: number;
  replies: number; // respostas humanas que fecharam uma espera, no período (§6.3)
  avgSeconds: number; // tempo médio de 1ª resposta dessas respostas
};

export default async function TeamReportPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "tasks.view");
  await recordRecent(user, "equipe-produtividade");
  const { range: rangeP, clinic: clinicP } = await searchParams;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, end, partial } = rangeToDates(range);
  // Limites de rangeToDates são instantes UTC reais (corretos p/ tarefas, que usam
  // completedAt — coluna REAL). Mas appointments.startsAt é FLUTUANTE (parede SP
  // como UTC): compará-lo com os limites reais desloca o período ~3h (puxa consulta
  // futura da manhã do mesmo dia; perde a faixa 00-03h SP na virada do mês). Usa
  // limites no referencial de parede SÓ no filtro de consultas (mesma correção do
  // INC514 no relatório de agenda). Os limites reais seguem no filtro de tarefas.
  const apptStartF = start ? saoPauloWallNow(start) : null;
  const apptEndF = saoPauloWallNow(end);
  const now = new Date();
  const teamView = TEAM_ROLES.includes(user.role);

  const clinicFilter = user.clinicId ? null : clinicP || null;

  // Tarefas no escopo do tenant (sem recorte de data: "concluídas" usa completedAt
  // dentro do período; "atrasadas/em aberto" é um retrato de agora).
  const taskConds = [tenantFilter(user, tasks.companyId, tasks.clinicId)];
  if (clinicFilter) taskConds.push(eq(tasks.clinicId, clinicFilter));
  const taskRows = await db
    .select({ assigneeId: tasks.assigneeId, status: tasks.status, dueAt: tasks.dueAt, completedAt: tasks.completedAt })
    .from(tasks)
    .where(and(...taskConds));

  // Consultas no período, por profissional.
  const apptConds = [tenantFilter(user, appointments.companyId, appointments.clinicId)];
  if (clinicFilter) apptConds.push(eq(appointments.clinicId, clinicFilter));
  const apptRows = await db
    .select({ doctorId: appointments.doctorId, status: appointments.status, startsAt: appointments.startsAt })
    .from(appointments)
    .where(and(...apptConds));

  // Usuários da empresa, incluindo inativos — papéis desativados ainda aparecem em
  // períodos históricos (13.6).
  const everyone = await db
    .select({ id: usersTable.id, name: usersTable.name, role: usersTable.role, active: usersTable.active, clinicId: usersTable.clinicId })
    .from(usersTable)
    .where(eq(usersTable.companyId, user.companyId));

  // Agregação por pessoa.
  const agg = new Map<string, PersonRow>();
  const seed = (id: string) => {
    if (!agg.has(id)) {
      const u = everyone.find((e) => e.id === id);
      agg.set(id, {
        id,
        name: u?.name ?? "Usuário removido",
        role: u?.role ?? "—",
        active: u?.active ?? false,
        done: 0, open: 0, overdue: 0, appts: 0, apptsDone: 0, replies: 0, avgSeconds: 0,
      });
    }
    return agg.get(id)!;
  };
  for (const t of taskRows) {
    if (!t.assigneeId) continue;
    const p = seed(t.assigneeId);
    if (t.status === "done" && t.completedAt && (!start || new Date(t.completedAt) >= start) && new Date(t.completedAt) <= end) p.done += 1;
    if (isOpenTask(t.status)) { p.open += 1; if (isOverdue(t.status, t.dueAt, now)) p.overdue += 1; }
  }
  for (const a of apptRows) {
    if (!a.doctorId) continue;
    const inRange = (!apptStartF || new Date(a.startsAt) >= apptStartF) && new Date(a.startsAt) <= apptEndF;
    if (!inRange) continue;
    const p = seed(a.doctorId);
    p.appts += 1;
    if (a.status === "done") p.apptsDone += 1;
  }

  // Tempo de resposta por atendente (§6.3): atribuição real de atendimento humano
  // na caixa de entrada. Só conta quem respondeu de verdade no período.
  const respStats = await responseTimesByUser(user, { start, end, clinicFilter });
  for (const [userId, s] of respStats) {
    const p = seed(userId);
    p.replies = s.replies;
    p.avgSeconds = s.avgSeconds;
  }

  // Linhas a mostrar. Visão de time: usuários ativos (respeitando o vínculo de
  // clínica) + qualquer usuário com atividade no recorte, mesmo inativo. Visão
  // própria: só o usuário.
  let rows: PersonRow[];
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

  const team = rows.reduce(
    (acc, p) => ({ done: acc.done + p.done, open: acc.open + p.open, overdue: acc.overdue + p.overdue, appts: acc.appts + p.appts }),
    { done: 0, open: 0, overdue: 0, appts: 0 },
  );
  const hasProfessionals = rows.some((p) => p.appts > 0 || p.role === "doctor");
  // Tempo médio de 1ª resposta do time: média ponderada pelas respostas das linhas.
  const replyTotals = rows.reduce((acc, p) => ({ replies: acc.replies + p.replies, sumSeconds: acc.sumSeconds + p.avgSeconds * p.replies }), { replies: 0, sumSeconds: 0 });
  const teamAvgResponse = replyTotals.replies > 0 ? Math.round(replyTotals.sumSeconds / replyTotals.replies) : null;

  const clinicList = user.clinicId ? [] : await db.select({ id: clinicsTable.id, name: clinicsTable.name }).from(clinicsTable).where(eq(clinicsTable.companyId, user.companyId));

  return (
    <div>
      <PageHeader backHref="/relatorios" backLabel="Relatórios" title="Produtividade da equipe" subtitle={teamView ? "Carga e entrega por pessoa e time: tarefas e consultas atendidas." : "A sua carga e entrega: tarefas e consultas atendidas."}>
        <div className="flex items-center gap-2">
          <a href={`/relatorios/equipe/export${buildQs({ range, clinic: clinicFilter })}`} className="btn btn-sm btn-outline">Exportar CSV</a>
          <Link href="/relatorios" className="btn btn-sm btn-ghost">Relatórios</Link>
        </div>
      </PageHeader>

      {/* Período + clínica */}
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-faint">Período:</span>
        {["7d", "30d", "90d", "mtd", "ytd", "all"].map((k) => (
          <FilterLink key={k} href={reportHref("/relatorios/equipe", k, clinicFilter)} active={range === k}>{rangeLabel(k)}</FilterLink>
        ))}
        {teamView && !user.clinicId && clinicList.length > 0 && (
          <>
            <span className="ml-2 text-faint">Clínica:</span>
            <FilterLink href={reportHref("/relatorios/equipe", range, null)} active={!clinicFilter}>Todas</FilterLink>
            {clinicList.map((c) => (
              <FilterLink key={c.id} href={reportHref("/relatorios/equipe", range, c.id)} active={clinicFilter === c.id}>{c.name}</FilterLink>
            ))}
          </>
        )}
      </div>

      <p className="mb-4 text-xs text-faint">
        {rangeLabel(range)} · fuso de Brasília · tarefas atribuídas ao responsável atual; concluídas contadas pela data de conclusão no período; atrasadas e em aberto são o retrato de hoje.
        {partial && <span className="ml-1 rounded badge badge-warn">período em curso (parcial)</span>}
      </p>

      {/* Destaques */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatLink label="Tarefas concluídas" value={team.done} href="/tarefas?status=done" />
        <StatLink label="Tarefas atrasadas" value={team.overdue} href="/tarefas?status=overdue" tone={team.overdue > 0 ? "danger" : undefined} />
        <Stat label="Taxa de conclusão" value={`${pct(team.done, team.done + team.open)}%`} />
        <Stat label="Tempo médio de 1ª resposta" value={teamAvgResponse != null ? formatResponseTime(teamAvgResponse) : "—"} />
        <Stat label="Consultas atendidas" value={team.appts} />
      </div>

      {/* Por pessoa */}
      <div className="card mt-5 p-5">
        <h2 className="text-sm font-medium">{teamView ? "Por pessoa" : "Você no período"}</h2>
        <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <thead>
            <tr className="text-left text-xs text-faint">
              <th className="pb-1 font-medium">Pessoa</th>
              <th className="pb-1 text-right font-medium">Concluídas</th>
              <th className="pb-1 text-right font-medium">Em aberto</th>
              <th className="pb-1 text-right font-medium">Atrasadas</th>
              <th className="pb-1 text-right font-medium">Respondidas</th>
              <th className="pb-1 text-right font-medium">Tempo médio 1ª resposta</th>
              {hasProfessionals && <th className="pb-1 text-right font-medium">Consultas</th>}
              {hasProfessionals && <th className="pb-1 text-right font-medium">Concluídas (consultas)</th>}
            </tr>
          </thead>
          <tbody className="stagger">
            {rows.map((p) => (
              <tr key={p.id} className="border-t border-line">
                <td className="py-1.5">
                  {p.name}
                  {!p.active && <span className="badge badge-muted ml-2">inativo</span>}
                </td>
                <td className="py-1.5 text-right tabular-nums">{p.done}</td>
                <td className="py-1.5 text-right tabular-nums text-muted">{p.open}</td>
                <td className={`py-1.5 text-right tabular-nums ${p.overdue > 0 ? "text-danger" : "text-muted"}`}>{p.overdue}</td>
                <td className="py-1.5 text-right tabular-nums" data-replies>{p.replies || "—"}</td>
                <td className="py-1.5 text-right tabular-nums text-muted" data-avg-response>{p.replies ? formatResponseTime(p.avgSeconds) : "—"}</td>
                {hasProfessionals && <td className="py-1.5 text-right tabular-nums">{p.appts || "—"}</td>}
                {hasProfessionals && <td className="py-1.5 text-right tabular-nums text-muted">{p.appts ? p.apptsDone : "—"}</td>}
              </tr>
            ))}
            {rows.length === 0 && (
              <tr><td colSpan={hasProfessionals ? 8 : 6} className="py-4 text-center text-xs text-faint">Sem atividade no período.</td></tr>
            )}
          </tbody>
        </table>
        </div>
      </div>

      {/* O que ainda não é atribuível — honestidade (13.0) */}
      <div className="card mt-4 border-dashed p-5">
        <h2 className="text-sm font-medium">Como ler o tempo de resposta</h2>
        <p className="mt-2 text-xs text-muted">
          Conta só o atendimento humano real: uma resposta enviada pela caixa de entrada que fecha uma espera aberta por uma mensagem do contato. Respostas da IA ou de automação encerram a espera mas não entram para nenhuma pessoa, porque não houve atendente. A conversão por pessoa (quantos atendimentos viraram agendamento) ainda depende de ligar cada conversa ao seu desfecho e entra num próximo passo, em vez de aparecer estimada.
        </p>
      </div>

      <div className="mt-4 flex items-center gap-4">
        <Link href="/tarefas" className="inline-flex items-center gap-1 text-sm link">Ver as tarefas <IconArrowRight className="h-4 w-4" /></Link>
        {hasProfessionals && <Link href="/agenda" className="inline-flex items-center gap-1 text-sm link">Ver a agenda <IconArrowRight className="h-4 w-4" /></Link>}
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: "danger" }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-faint">{label}</p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : ""}`}>{value}</p>
    </div>
  );
}
function StatLink({ label, value, href, tone }: { label: string; value: number | string; href: string; tone?: "danger" }) {
  return (
    <Link href={href} className="group card card-hover p-4 block">
      <p className="flex items-center justify-between text-xs text-faint">
        {label}
        <IconArrowRight className="h-3.5 w-3.5 text-faint transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-brand" />
      </p>
      <p className={`mt-1 text-xl font-semibold tabular-nums ${tone === "danger" ? "text-danger" : ""}`}>{value}</p>
    </Link>
  );
}
function buildQs(o: { range: string; clinic: string | null }): string {
  const p = new URLSearchParams();
  if (o.range) p.set("range", o.range);
  if (o.clinic) p.set("clinic", o.clinic);
  const s = p.toString();
  return s ? `?${s}` : "";
}
