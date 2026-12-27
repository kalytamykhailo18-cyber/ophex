import "server-only";
import { and, desc, eq, gt, ilike, inArray, like, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  companies,
  subscriptions,
  integrations,
  invoices,
  automationRuns,
  users,
  auditLogs,
  platformAuditLogs,
  platformSupportNotes,
} from "@/db/schema";
import { isPlan, PLANS, type PlanId } from "@/lib/billing";
import { likeContains } from "@/lib/sql-like";

const DAY = 24 * 60 * 60 * 1000;

// Rótulos amigáveis das integrações para a tela de suporte (a chave crua é técnica).
const INTEGRATION_LABEL: Record<string, string> = {
  whatsapp: "WhatsApp",
  memed: "Memed",
  google_calendar: "Google Agenda",
  asaas: "Asaas",
  stripe: "Stripe",
};
function integrationLabel(key: string): string {
  return INTEGRATION_LABEL[key] ?? key;
}

export type IncidentKind = "integration" | "invoice" | "past_due" | "suspended" | "automation";

export type Incident = {
  companyId: string;
  companyName: string;
  kind: IncidentKind;
  label: string;
  detail: string;
  at: Date | null;
};

export type OperationalStatus = {
  healthy: boolean;
  counts: { integrationErrors: number; failedInvoices: number; pastDue: number; suspended: number; failedRuns: number };
  incidents: Incident[];
};

// Painel de saúde da plataforma (spec 15.5): erros e incidentes derivados dos
// sinais que já existem — integrações com erro, faturas falhas, assinaturas
// vencidas/suspensas e automações que falharam nos últimos 7 dias. Leitura de
// metadados, sem abrir o conteúdo de nenhum inquilino. As listas vêm limitadas;
// são os incidentes mais recentes, que é o que a operação age primeiro.
export async function getOperationalStatus(): Promise<OperationalStatus> {
  const since = new Date(Date.now() - 7 * DAY);
  const [intErr, failedInv, subRows, failedRuns] = await Promise.all([
    db
      .select({ companyId: integrations.companyId, name: companies.name, key: integrations.key, detail: integrations.statusDetail, at: integrations.updatedAt })
      .from(integrations)
      .innerJoin(companies, eq(companies.id, integrations.companyId))
      .where(eq(integrations.status, "error"))
      .orderBy(desc(integrations.updatedAt))
      .limit(50),
    db
      .select({ companyId: invoices.companyId, name: companies.name, reference: invoices.reference, at: invoices.issuedAt })
      .from(invoices)
      .innerJoin(companies, eq(companies.id, invoices.companyId))
      .where(eq(invoices.status, "failed"))
      .orderBy(desc(invoices.issuedAt))
      .limit(50),
    db
      .select({ companyId: subscriptions.companyId, name: companies.name, status: subscriptions.status, at: subscriptions.updatedAt })
      .from(subscriptions)
      .innerJoin(companies, eq(companies.id, subscriptions.companyId))
      .where(inArray(subscriptions.status, ["past_due", "suspended"]))
      .orderBy(desc(subscriptions.updatedAt))
      .limit(50),
    db
      .select({ companyId: automationRuns.companyId, name: companies.name, summary: automationRuns.summary, at: automationRuns.createdAt })
      .from(automationRuns)
      .innerJoin(companies, eq(companies.id, automationRuns.companyId))
      .where(and(eq(automationRuns.status, "failed"), gt(automationRuns.createdAt, since)))
      .orderBy(desc(automationRuns.createdAt))
      .limit(50),
  ]);

  const pastDue = subRows.filter((s) => s.status === "past_due");
  const suspended = subRows.filter((s) => s.status === "suspended");

  const incidents: Incident[] = [
    ...intErr.map((r): Incident => ({ companyId: r.companyId, companyName: r.name, kind: "integration", label: `Integração com erro: ${integrationLabel(r.key)}`, detail: r.detail ?? "A conexão está com erro.", at: r.at })),
    ...failedInv.map((r): Incident => ({ companyId: r.companyId, companyName: r.name, kind: "invoice", label: "Pagamento falhou", detail: `Fatura ${r.reference} não foi paga.`, at: r.at })),
    ...pastDue.map((r): Incident => ({ companyId: r.companyId, companyName: r.name, kind: "past_due", label: "Assinatura em atraso", detail: "O pagamento está vencido e em cobrança.", at: r.at })),
    ...suspended.map((r): Incident => ({ companyId: r.companyId, companyName: r.name, kind: "suspended", label: "Inquilino suspenso", detail: "O espaço está suspenso.", at: r.at })),
    ...failedRuns.map((r): Incident => ({ companyId: r.companyId, companyName: r.name, kind: "automation", label: "Automação falhou", detail: r.summary || "Uma automação falhou ao executar.", at: r.at })),
  ].sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));

  const counts = {
    integrationErrors: intErr.length,
    failedInvoices: failedInv.length,
    pastDue: pastDue.length,
    suspended: suspended.length,
    failedRuns: failedRuns.length,
  };

  return {
    healthy: incidents.length === 0,
    counts,
    incidents: incidents.slice(0, 25),
  };
}

export type SupportSearchRow = { id: string; name: string; plan: PlanId | null; status: string };

// Busca de inquilino por nome (spec 15.5: procurar um inquilino). Só metadados.
export async function searchTenants(query: string): Promise<SupportSearchRow[]> {
  const q = query.trim();
  const rows = await db
    .select({ id: companies.id, name: companies.name, plan: subscriptions.plan, status: subscriptions.status })
    .from(companies)
    .leftJoin(subscriptions, eq(subscriptions.companyId, companies.id))
    .where(q ? ilike(companies.name, likeContains(q)) : sql`true`)
    .orderBy(companies.name)
    .limit(20);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    plan: r.plan && isPlan(r.plan) ? (r.plan as PlanId) : null,
    status: r.status ?? "trialing",
  }));
}

export type SupportHistoryEntry = {
  id: string;
  kind: "access" | "note";
  operatorName: string;
  text: string;
  reason: string | null;
  createdAt: Date;
};

export type TenantSupportView = {
  id: string;
  name: string;
  plan: PlanId | null;
  status: string;
  createdAt: Date;
  users: number;
  lastActiveAt: Date | null;
  issues: Incident[];
  history: SupportHistoryEntry[];
};

// Visão de suporte de um inquilino (spec 15.5): metadados, os problemas recentes
// ligados a ele e o histórico de suporte (acessos abertos com motivo + notas).
export async function getTenantSupportView(companyId: string): Promise<TenantSupportView | null> {
  const base = await db
    .select({ id: companies.id, name: companies.name, createdAt: companies.createdAt, plan: subscriptions.plan, status: subscriptions.status })
    .from(companies)
    .leftJoin(subscriptions, eq(subscriptions.companyId, companies.id))
    .where(eq(companies.id, companyId))
    .limit(1);
  const c = base[0];
  if (!c) return null;

  const since = new Date(Date.now() - 7 * DAY);
  const [userCount, lastActive, intErr, failedInv, failedRuns, accessLogs, notes] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(users).where(eq(users.companyId, companyId)),
    db.select({ last: sql<Date>`max(${auditLogs.createdAt})` }).from(auditLogs).where(eq(auditLogs.companyId, companyId)),
    db.select({ key: integrations.key, detail: integrations.statusDetail, at: integrations.updatedAt }).from(integrations).where(and(eq(integrations.companyId, companyId), eq(integrations.status, "error"))).orderBy(desc(integrations.updatedAt)),
    db.select({ reference: invoices.reference, at: invoices.issuedAt }).from(invoices).where(and(eq(invoices.companyId, companyId), eq(invoices.status, "failed"))).orderBy(desc(invoices.issuedAt)).limit(10),
    db.select({ summary: automationRuns.summary, at: automationRuns.createdAt }).from(automationRuns).where(and(eq(automationRuns.companyId, companyId), eq(automationRuns.status, "failed"), gt(automationRuns.createdAt, since))).orderBy(desc(automationRuns.createdAt)).limit(10),
    db.select({ id: platformAuditLogs.id, operatorName: platformAuditLogs.operatorName, detail: platformAuditLogs.detail, reason: platformAuditLogs.reason, createdAt: platformAuditLogs.createdAt }).from(platformAuditLogs).where(and(eq(platformAuditLogs.targetCompanyId, companyId), like(platformAuditLogs.action, "support.%"))).orderBy(desc(platformAuditLogs.createdAt)).limit(30),
    db.select({ id: platformSupportNotes.id, operatorName: platformSupportNotes.operatorName, body: platformSupportNotes.body, createdAt: platformSupportNotes.createdAt }).from(platformSupportNotes).where(eq(platformSupportNotes.companyId, companyId)).orderBy(desc(platformSupportNotes.createdAt)).limit(30),
  ]);

  const plan = c.plan && isPlan(c.plan) ? (c.plan as PlanId) : null;
  const status = c.status ?? "trialing";
  const name = c.name;

  const issues: Incident[] = [
    ...intErr.map((r): Incident => ({ companyId, companyName: name, kind: "integration", label: `Integração com erro: ${integrationLabel(r.key)}`, detail: r.detail ?? "A conexão está com erro.", at: r.at })),
    ...failedInv.map((r): Incident => ({ companyId, companyName: name, kind: "invoice", label: "Pagamento falhou", detail: `Fatura ${r.reference} não foi paga.`, at: r.at })),
    ...(status === "past_due" ? [{ companyId, companyName: name, kind: "past_due" as const, label: "Assinatura em atraso", detail: "O pagamento está vencido e em cobrança.", at: null }] : []),
    ...(status === "suspended" ? [{ companyId, companyName: name, kind: "suspended" as const, label: "Inquilino suspenso", detail: "O espaço está suspenso.", at: null }] : []),
    ...failedRuns.map((r): Incident => ({ companyId, companyName: name, kind: "automation", label: "Automação falhou", detail: r.summary || "Uma automação falhou ao executar.", at: r.at })),
  ].sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0));

  const history: SupportHistoryEntry[] = [
    ...accessLogs.map((r): SupportHistoryEntry => ({ id: r.id, kind: "access", operatorName: r.operatorName, text: r.detail, reason: r.reason, createdAt: r.createdAt })),
    ...notes.map((r): SupportHistoryEntry => ({ id: r.id, kind: "note", operatorName: r.operatorName, text: r.body, reason: null, createdAt: r.createdAt })),
  ].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  return {
    id: c.id,
    name,
    plan,
    status,
    createdAt: c.createdAt,
    users: userCount[0]?.n ?? 0,
    lastActiveAt: lastActive[0]?.last ? new Date(lastActive[0].last) : null,
    issues,
    history,
  };
}
