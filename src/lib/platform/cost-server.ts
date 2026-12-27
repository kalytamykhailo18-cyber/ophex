import "server-only";
import { and, eq, gte, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { companies, subscriptions, aiUsageEvents, waConversations, documents } from "@/db/schema";
import { netCents, isPaying } from "@/lib/platform/billing";
import { computeCost, marginCents, marginFlag, platformMarginAlert, type CostBreakdown, type MarginFlag } from "@/lib/platform/cost";
import { isPlan, PLANS, type PlanId } from "@/lib/billing";
import { saoPauloMonthStart } from "@/lib/tz";

// A margem compara custo contra a RECEITA MENSAL (priceCents é por mês) e as
// tarifas de custo são mensais (infra por mês, armazenamento por GB/mês). Logo o
// consumo variável (IA e conversas de WhatsApp) também tem de ser do MÊS corrente,
// não acumulado desde sempre — senão um inquilino antigo somaria meses de IA/WA
// contra uma só mensalidade e apareceria como "prejuízo" falso. Mês no fuso da
// clínica (Brasília), coerente com os demais medidores (billing-usage/ia-uso).

export type TenantCost = {
  companyId: string;
  name: string;
  plan: PlanId | null;
  status: string;
  revenueCents: number;
  cost: CostBreakdown;
  marginCents: number;
  flag: MarginFlag;
};

export type PlatformCost = {
  tenants: TenantCost[];
  totalRevenueCents: number;
  totalCostCents: number;
  totalMarginCents: number;
  alert: boolean;
  lossCount: number;
};

async function aiCostByCompany(): Promise<Map<string, number>> {
  const rows = await db
    .select({ companyId: aiUsageEvents.companyId, cents: sql<number>`coalesce(sum(${aiUsageEvents.costCents}), 0)::int` })
    .from(aiUsageEvents)
    .where(gte(aiUsageEvents.createdAt, saoPauloMonthStart()))
    .groupBy(aiUsageEvents.companyId);
  return new Map(rows.map((r) => [r.companyId, r.cents]));
}

async function waCountByCompany(): Promise<Map<string, number>> {
  const rows = await db
    .select({ companyId: waConversations.companyId, n: sql<number>`count(*)::int` })
    .from(waConversations)
    .where(gte(waConversations.createdAt, saoPauloMonthStart()))
    .groupBy(waConversations.companyId);
  return new Map(rows.map((r) => [r.companyId, r.n]));
}

async function storageByCompany(): Promise<Map<string, number>> {
  const rows = await db
    .select({ companyId: documents.companyId, kb: sql<number>`coalesce(sum(${documents.sizeKb}), 0)::int` })
    .from(documents)
    .where(isNull(documents.deletedAt))
    .groupBy(documents.companyId);
  return new Map(rows.map((r) => [r.companyId, r.kb]));
}

export async function getPlatformCost(): Promise<PlatformCost> {
  const [subs, ai, wa, storage] = await Promise.all([
    db
      .select({ companyId: companies.id, name: companies.name, plan: subscriptions.plan, status: subscriptions.status, priceCents: subscriptions.priceCents, discountCents: subscriptions.discountCents })
      .from(companies)
      .leftJoin(subscriptions, eq(subscriptions.companyId, companies.id)),
    aiCostByCompany(),
    waCountByCompany(),
    storageByCompany(),
  ]);

  const tenants: TenantCost[] = subs.map((s) => {
    const status = s.status ?? "trialing";
    const revenueCents = isPaying(status) ? netCents(s.priceCents ?? 0, s.discountCents ?? 0) : 0;
    const cost = computeCost({ aiCostCents: ai.get(s.companyId) ?? 0, waConversations: wa.get(s.companyId) ?? 0, storageKb: storage.get(s.companyId) ?? 0 });
    const plan = s.plan && isPlan(s.plan) ? (s.plan as PlanId) : null;
    return {
      companyId: s.companyId,
      name: s.name,
      plan,
      status,
      revenueCents,
      cost,
      marginCents: marginCents(revenueCents, cost.totalCents),
      flag: marginFlag(status, revenueCents, cost.totalCents),
    };
  });

  const totalRevenueCents = tenants.reduce((a, t) => a + t.revenueCents, 0);
  const totalCostCents = tenants.reduce((a, t) => a + t.cost.totalCents, 0);

  return {
    tenants: tenants.sort((a, b) => a.marginCents - b.marginCents),
    totalRevenueCents,
    totalCostCents,
    totalMarginCents: totalRevenueCents - totalCostCents,
    alert: platformMarginAlert(totalRevenueCents, totalCostCents),
    lossCount: tenants.filter((t) => t.flag === "loss").length,
  };
}

export async function getTenantCost(companyId: string): Promise<TenantCost | null> {
  const rows = await db
    .select({ companyId: companies.id, name: companies.name, plan: subscriptions.plan, status: subscriptions.status, priceCents: subscriptions.priceCents, discountCents: subscriptions.discountCents })
    .from(companies)
    .leftJoin(subscriptions, eq(subscriptions.companyId, companies.id))
    .where(eq(companies.id, companyId))
    .limit(1);
  const s = rows[0];
  if (!s) return null;

  const monthStart = saoPauloMonthStart();
  const [aiRow, waRow, stRow] = await Promise.all([
    db.select({ cents: sql<number>`coalesce(sum(${aiUsageEvents.costCents}), 0)::int` }).from(aiUsageEvents).where(and(eq(aiUsageEvents.companyId, companyId), gte(aiUsageEvents.createdAt, monthStart))),
    db.select({ n: sql<number>`count(*)::int` }).from(waConversations).where(and(eq(waConversations.companyId, companyId), gte(waConversations.createdAt, monthStart))),
    db.select({ kb: sql<number>`coalesce(sum(${documents.sizeKb}), 0)::int` }).from(documents).where(and(eq(documents.companyId, companyId), isNull(documents.deletedAt))),
  ]);

  const status = s.status ?? "trialing";
  const revenueCents = isPaying(status) ? netCents(s.priceCents ?? 0, s.discountCents ?? 0) : 0;
  const cost = computeCost({ aiCostCents: aiRow[0]?.cents ?? 0, waConversations: waRow[0]?.n ?? 0, storageKb: stRow[0]?.kb ?? 0 });
  const plan = s.plan && isPlan(s.plan) ? (s.plan as PlanId) : null;
  return {
    companyId: s.companyId,
    name: s.name,
    plan,
    status,
    revenueCents,
    cost,
    marginCents: marginCents(revenueCents, cost.totalCents),
    flag: marginFlag(status, revenueCents, cost.totalCents),
  };
}
