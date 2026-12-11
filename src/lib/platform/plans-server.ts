import "server-only";
import { asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { platformPlans, subscriptions } from "@/db/schema";
import type { PlatformPlan } from "@/db/schema";

export type PlanWithUsage = PlatformPlan & { subscribers: number };

// Quantas assinaturas existem por chave de plano, para o aviso de impacto.
async function subscribersByPlan(): Promise<Map<string, number>> {
  const rows = await db
    .select({ plan: subscriptions.plan, n: sql<number>`count(*)::int` })
    .from(subscriptions)
    .groupBy(subscriptions.plan);
  return new Map(rows.map((r) => [r.plan as string, r.n]));
}

export async function listPlans(): Promise<PlanWithUsage[]> {
  const [plans, subs] = await Promise.all([
    db.select().from(platformPlans).orderBy(asc(platformPlans.sortOrder), asc(platformPlans.priceCents)),
    subscribersByPlan(),
  ]);
  return plans.map((p) => ({ ...p, subscribers: subs.get(p.key) ?? 0 }));
}

export async function getPlan(key: string): Promise<PlanWithUsage | null> {
  const rows = await db.select().from(platformPlans).where(eq(platformPlans.key, key)).limit(1);
  const p = rows[0];
  if (!p) return null;
  const subs = await subscribersByPlan();
  return { ...p, subscribers: subs.get(p.key) ?? 0 };
}
