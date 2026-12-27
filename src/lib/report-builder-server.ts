// §13.8 Execução do construtor de relatórios (servidor, NÃO "use server"):
// transforma uma configuração normalizada numa consulta real, SEMPRE no escopo de
// quem abre (tenantFilter + vínculo de clínica), nunca na visão mais ampla do
// autor. Só colunas da lista branca entram — nada de SQL livre.
import { and, eq, gte, lte, sql, inArray } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { db } from "@/db";
import {
  patients,
  appointments,
  payments,
  tasks,
  aiConversations,
  users as usersTable,
  services as servicesTable,
  savedReports,
} from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import { rangeToDates } from "@/lib/reports";
import { saoPauloWallNow } from "@/lib/tz";
import { subjectByKey, dimByKey, metricLabel, isCurrencyMetric } from "@/lib/report-builder";
import type { SavedReportConfig, SavedReport } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export type ReportResultRow = { key: string; label: string; value: number };
export type ReportResult = {
  ok: boolean;
  metricLabel: string;
  currency: boolean;
  groupLabel: string | null;
  rows: ReportResultRow[];
  total: number;
};

// Mapa de colunas por assunto (lista branca). Mantém a tradução assunto→tabela
// num só lugar, longe da configuração vinda do usuário.
type SubjectMap = {
  company: AnyPgColumn;
  clinic: AnyPgColumn;
  date: AnyPgColumn;
  // A coluna de data é "flutuante" (hora de parede de SP gravada como se UTC,
  // ex.: appointments.startsAt), então os limites de período (que vêm em UTC
  // real de rangeToDates) precisam ir para o mesmo referencial de parede antes
  // de comparar — senão o relatório erra a faixa de 3h na virada do dia/mês.
  dateFloating?: boolean;
  dim: Record<string, AnyPgColumn>;
  sum: Record<string, AnyPgColumn>;
  from: PgTable;
};

function mapFor(subjectKey: string): SubjectMap | null {
  switch (subjectKey) {
    case "contacts":
      return { company: patients.companyId, clinic: patients.clinicId, date: patients.createdAt, from: patients,
        dim: { stage: patients.stage, source: patients.source, payerType: patients.payerType, consentStatus: patients.consentStatus }, sum: {} };
    case "appointments":
      return { company: appointments.companyId, clinic: appointments.clinicId, date: appointments.startsAt, dateFloating: true, from: appointments,
        dim: { status: appointments.status, doctor: appointments.doctorId, service: appointments.serviceId }, sum: {} };
    case "charges":
      return { company: payments.companyId, clinic: payments.clinicId, date: payments.createdAt, from: payments,
        dim: { status: payments.status, method: payments.method }, sum: { amount: payments.amountCents, received: payments.amountPaidCents } };
    case "tasks":
      return { company: tasks.companyId, clinic: tasks.clinicId, date: tasks.createdAt, from: tasks,
        dim: { status: tasks.status, priority: tasks.priority, type: tasks.type, assignee: tasks.assigneeId }, sum: {} };
    case "conversations":
      return { company: aiConversations.companyId, clinic: aiConversations.clinicId, date: aiConversations.startedAt, from: aiConversations,
        dim: { outcome: aiConversations.outcome, channel: aiConversations.channel, agent: aiConversations.agentName }, sum: {} };
    default:
      return null;
  }
}

export async function runReport(user: CurrentUser, config: SavedReportConfig): Promise<ReportResult> {
  const subject = subjectByKey(config.subject);
  const m = mapFor(config.subject);
  const empty: ReportResult = { ok: false, metricLabel: "", currency: false, groupLabel: null, rows: [], total: 0 };
  if (!subject || !m) return empty;
  // Reforço do escopo do leitor: só roda se o papel vê os dados do assunto.
  if (!user.capabilities.includes(subject.cap)) return empty;

  const { start, end } = rangeToDates(config.range);
  // Para uma coluna flutuante (appointments.startsAt), os limites UTC reais
  // precisam ir ao referencial de parede de SP antes de comparar (ver dateFloating).
  const startB = m.dateFloating && start ? saoPauloWallNow(start) : start;
  const endB = m.dateFloating ? saoPauloWallNow(end) : end;
  const conds = [tenantFilter(user, m.company, m.clinic), lte(m.date, endB)];
  if (startB) conds.push(gte(m.date, startB));
  // Filtro enum opcional.
  if (config.filterField && config.filterValue) {
    const col = m.dim[config.filterField];
    if (col) conds.push(eq(col, config.filterValue));
  }

  const isSum = config.metric.startsWith("sum:");
  const sumKey = isSum ? config.metric.slice(4) : null;
  const sumCol = sumKey ? m.sum[sumKey] : null;
  if (isSum && !sumCol) return empty; // soma pedida num campo inexistente
  const agg = sumCol ? sql<number>`coalesce(sum(${sumCol}),0)::int` : sql<number>`count(*)::int`;

  const mLabel = metricLabel(subject, config.metric);
  const currency = isCurrencyMetric(subject, config.metric);

  // Total geral (sempre calculado — é o número de topo / o caso "sem agrupamento").
  const [tot] = await db.select({ v: agg }).from(m.from).where(and(...conds));
  const total = Number(tot?.v ?? 0);

  const groupDim = dimByKey(subject, config.groupBy);
  if (!groupDim) {
    return { ok: true, metricLabel: mLabel, currency, groupLabel: null, rows: [], total };
  }

  // Coluna de agrupamento resolvida no mapa de query (m.dim). Guarda simétrica à
  // da soma (sumCol acima): o catálogo de dimensões (SUBJECTS em report-builder.ts)
  // e o mapa de colunas (mapFor) são mantidos separados; se um dia divergirem (uma
  // dimensão nova no catálogo sem coluna no mapa), groupCol seria undefined e o
  // .groupBy(undefined) derrubaria a página do relatório. Nesse caso cai no
  // resultado só-total, como quando não há agrupamento.
  const groupCol = m.dim[groupDim.key];
  if (!groupCol) {
    return { ok: true, metricLabel: mLabel, currency, groupLabel: null, rows: [], total };
  }
  const grouped = await db
    .select({ k: groupCol, v: agg })
    .from(m.from)
    .where(and(...conds))
    .groupBy(groupCol);

  // Tradução das chaves em rótulos.
  let labelOf: (k: string | null) => string;
  if (groupDim.kind === "user") {
    const ids = grouped.map((r) => r.k).filter((v): v is string => !!v);
    // Escopo por empresa na resolução dos nomes (paridade com assigneeNames): os
    // ids já vêm da agregação com tenantFilter (são da empresa do leitor), então o
    // filtro é result-neutral, mas mantém a defesa em profundidade do resto do
    // módulo — nenhum join de relatório lê fora do inquilino nem por engano.
    const names = ids.length ? await db.select({ id: usersTable.id, name: usersTable.name }).from(usersTable).where(and(eq(usersTable.companyId, user.companyId), inArray(usersTable.id, ids))) : [];
    labelOf = (k) => (k ? names.find((n) => n.id === k)?.name ?? "—" : "Sem responsável");
  } else if (groupDim.kind === "service") {
    const ids = grouped.map((r) => r.k).filter((v): v is string => !!v);
    const svcs = ids.length ? await db.select({ id: servicesTable.id, name: servicesTable.name }).from(servicesTable).where(and(eq(servicesTable.companyId, user.companyId), inArray(servicesTable.id, ids))) : [];
    labelOf = (k) => (k ? svcs.find((s) => s.id === k)?.name ?? "—" : "Sem serviço");
  } else if (groupDim.kind === "enum") {
    labelOf = (k) => (k ? groupDim.options?.find((o) => o.value === k)?.label ?? k : "—");
  } else {
    labelOf = (k) => k || "—";
  }

  const rows: ReportResultRow[] = grouped
    .map((r) => ({ key: String(r.k ?? ""), label: labelOf(r.k as string | null), value: Number(r.v ?? 0) }))
    .sort((a, b) => b.value - a.value);

  return { ok: true, metricLabel: mLabel, currency, groupLabel: groupDim.label, rows, total };
}

// Relatórios salvos que o usuário pode abrir: os seus + os da empresa marcados
// como "company" cujo assunto o seu papel pode ver (13.8). O dono vê os próprios
// mesmo privados; os compartilhados rodam sempre no escopo do leitor.
export async function listSavedReports(user: CurrentUser): Promise<SavedReport[]> {
  const rows = await db.select().from(savedReports).where(eq(savedReports.companyId, user.companyId));
  return rows.filter((r) => {
    if (r.ownerId === user.id) return true;
    if (r.visibility !== "company") return false;
    const subject = subjectByKey(r.subject);
    return !!subject && user.capabilities.includes(subject.cap);
  });
}

export async function getSavedReport(user: CurrentUser, id: string): Promise<SavedReport | null> {
  const [r] = await db.select().from(savedReports).where(and(eq(savedReports.id, id), eq(savedReports.companyId, user.companyId))).limit(1);
  if (!r) return null;
  if (r.ownerId === user.id) return r;
  if (r.visibility !== "company") return null;
  const subject = subjectByKey(r.subject);
  if (!subject || !user.capabilities.includes(subject.cap)) return null;
  return r;
}
