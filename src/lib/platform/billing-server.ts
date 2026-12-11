import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { companies, subscriptions, invoices } from "@/db/schema";
import { netCents, isPaying } from "@/lib/platform/billing";
import { isPlan, PLANS, type PlanId } from "@/lib/billing";

export type BillingSummary = {
  mrrCents: number;
  counts: { active: number; trialing: number; pastDue: number; suspended: number; canceled: number; total: number };
  churnRate: number;
  outstandingCents: number;
};

export type DunningRow = {
  companyId: string;
  name: string;
  plan: PlanId | null;
  netCents: number;
  dunningStage: number;
  pastDueSince: Date | null;
};

export type InvoiceRow = {
  id: string;
  companyId: string;
  companyName: string;
  reference: string;
  amountCents: number;
  status: string;
  issuedAt: Date;
};

// Panorama financeiro da plataforma: MRR (soma líquida das assinaturas
// pagantes), contagem por estado, churn e total em aberto.
export async function getBillingSummary(): Promise<BillingSummary> {
  const subs = await db
    .select({ status: subscriptions.status, priceCents: subscriptions.priceCents, discountCents: subscriptions.discountCents })
    .from(subscriptions);

  const counts = { active: 0, trialing: 0, pastDue: 0, suspended: 0, canceled: 0, total: subs.length };
  let mrrCents = 0;
  for (const s of subs) {
    if (s.status === "active") counts.active++;
    else if (s.status === "trialing") counts.trialing++;
    else if (s.status === "past_due") counts.pastDue++;
    else if (s.status === "suspended") counts.suspended++;
    else if (s.status === "canceled") counts.canceled++;
    if (isPaying(s.status)) mrrCents += netCents(s.priceCents, s.discountCents);
  }
  const churnRate = counts.total > 0 ? counts.canceled / counts.total : 0;

  const outstanding = await db
    .select({ s: sql<number>`coalesce(sum(${invoices.amountCents}), 0)::int` })
    .from(invoices)
    .where(inArray(invoices.status, ["open", "failed"]));

  return { mrrCents, counts, churnRate, outstandingCents: outstanding[0]?.s ?? 0 };
}

// Inquilinos em cobrança de atraso (past_due), para a fila de dunning.
export async function getDunningQueue(): Promise<DunningRow[]> {
  const rows = await db
    .select({
      companyId: subscriptions.companyId,
      name: companies.name,
      plan: subscriptions.plan,
      priceCents: subscriptions.priceCents,
      discountCents: subscriptions.discountCents,
      dunningStage: subscriptions.dunningStage,
      pastDueSince: subscriptions.pastDueSince,
    })
    .from(subscriptions)
    .innerJoin(companies, eq(companies.id, subscriptions.companyId))
    .where(eq(subscriptions.status, "past_due"))
    .orderBy(desc(subscriptions.pastDueSince));
  return rows.map((r) => ({
    companyId: r.companyId,
    name: r.name,
    plan: r.plan && isPlan(r.plan) ? (r.plan as PlanId) : null,
    netCents: netCents(r.priceCents, r.discountCents),
    dunningStage: r.dunningStage,
    pastDueSince: r.pastDueSince,
  }));
}

export async function getRecentInvoices(limit = 30): Promise<InvoiceRow[]> {
  return db
    .select({
      id: invoices.id,
      companyId: invoices.companyId,
      companyName: companies.name,
      reference: invoices.reference,
      amountCents: invoices.amountCents,
      status: invoices.status,
      issuedAt: invoices.issuedAt,
    })
    .from(invoices)
    .innerJoin(companies, eq(companies.id, invoices.companyId))
    .orderBy(desc(invoices.issuedAt))
    .limit(limit);
}

export type TenantBilling = {
  companyId: string;
  name: string;
  plan: PlanId | null;
  planName: string | null;
  status: string;
  priceCents: number;
  discountCents: number;
  netCents: number;
  dunningStage: number;
  invoices: InvoiceRow[];
};

export async function getTenantBilling(companyId: string): Promise<TenantBilling | null> {
  const rows = await db
    .select({
      companyId: subscriptions.companyId,
      name: companies.name,
      plan: subscriptions.plan,
      status: subscriptions.status,
      priceCents: subscriptions.priceCents,
      discountCents: subscriptions.discountCents,
      dunningStage: subscriptions.dunningStage,
    })
    .from(companies)
    .leftJoin(subscriptions, eq(subscriptions.companyId, companies.id))
    .where(eq(companies.id, companyId))
    .limit(1);
  const r = rows[0];
  if (!r) return null;

  const invs = await db
    .select({
      id: invoices.id,
      companyId: invoices.companyId,
      companyName: companies.name,
      reference: invoices.reference,
      amountCents: invoices.amountCents,
      status: invoices.status,
      issuedAt: invoices.issuedAt,
    })
    .from(invoices)
    .innerJoin(companies, eq(companies.id, invoices.companyId))
    .where(eq(invoices.companyId, companyId))
    .orderBy(desc(invoices.issuedAt));

  const plan = r.plan && isPlan(r.plan) ? (r.plan as PlanId) : null;
  return {
    companyId: r.companyId ?? companyId,
    name: r.name,
    plan,
    planName: plan ? PLANS[plan].name : null,
    status: r.status ?? "trialing",
    priceCents: r.priceCents ?? 0,
    discountCents: r.discountCents ?? 0,
    netCents: netCents(r.priceCents ?? 0, r.discountCents ?? 0),
    dunningStage: r.dunningStage ?? 0,
    invoices: invs,
  };
}
