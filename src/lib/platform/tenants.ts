import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { companies, subscriptions, users, clinics, patients, auditLogs, platformAuditLogs } from "@/db/schema";
import { PLANS, isPlan, type PlanId } from "@/lib/billing";

export type TenantHealth = "suspended" | "past_due" | "trial_ending" | "no_users";

export type TenantRow = {
  id: string;
  name: string;
  createdAt: Date;
  plan: PlanId | null;
  status: string;
  trialEndsAt: Date | null;
  users: number;
  userLimit: number | null;
  clinics: number;
  patients: number;
  lastActiveAt: Date | null;
  health: TenantHealth[];
};

const DAY = 24 * 60 * 60 * 1000;

function healthFlags(status: string, trialEndsAt: Date | null, userCount: number): TenantHealth[] {
  const flags: TenantHealth[] = [];
  if (status === "suspended") flags.push("suspended");
  if (status === "past_due") flags.push("past_due");
  if (status === "trialing" && trialEndsAt && trialEndsAt.getTime() - Date.now() < 7 * DAY) flags.push("trial_ending");
  if (userCount === 0) flags.push("no_users");
  return flags;
}

async function countsByCompany() {
  const [u, c, p, a] = await Promise.all([
    db.select({ companyId: users.companyId, n: sql<number>`count(*)::int` }).from(users).groupBy(users.companyId),
    db.select({ companyId: clinics.companyId, n: sql<number>`count(*)::int` }).from(clinics).groupBy(clinics.companyId),
    db.select({ companyId: patients.companyId, n: sql<number>`count(*)::int` }).from(patients).groupBy(patients.companyId),
    db.select({ companyId: auditLogs.companyId, last: sql<Date>`max(${auditLogs.createdAt})` }).from(auditLogs).groupBy(auditLogs.companyId),
  ]);
  const map = (rows: { companyId: string; n: number }[]) => new Map(rows.map((r) => [r.companyId, r.n]));
  return {
    users: map(u),
    clinics: map(c),
    patients: map(p),
    lastActive: new Map(a.map((r) => [r.companyId, r.last ? new Date(r.last) : null])),
  };
}

export async function listTenants(): Promise<TenantRow[]> {
  const rows = await db
    .select({
      id: companies.id,
      name: companies.name,
      createdAt: companies.createdAt,
      plan: subscriptions.plan,
      status: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
    })
    .from(companies)
    .leftJoin(subscriptions, eq(subscriptions.companyId, companies.id))
    .orderBy(desc(companies.createdAt));

  const counts = await countsByCompany();

  return rows.map((r) => {
    const plan = r.plan && isPlan(r.plan) ? (r.plan as PlanId) : null;
    const userCount = counts.users.get(r.id) ?? 0;
    const status = r.status ?? "trialing";
    return {
      id: r.id,
      name: r.name,
      createdAt: r.createdAt,
      plan,
      status,
      trialEndsAt: r.trialEndsAt,
      users: userCount,
      userLimit: plan ? PLANS[plan].limits.users : null,
      clinics: counts.clinics.get(r.id) ?? 0,
      patients: counts.patients.get(r.id) ?? 0,
      lastActiveAt: counts.lastActive.get(r.id) ?? null,
      health: healthFlags(status, r.trialEndsAt, userCount),
    };
  });
}

export type TenantDetail = TenantRow & {
  priceCents: number | null;
  recent: { id: string; operatorName: string; action: string; detail: string; reason: string | null; createdAt: Date }[];
  suspendReason: string | null;
};

export async function getTenant(id: string): Promise<TenantDetail | null> {
  const rows = await db
    .select({
      id: companies.id,
      name: companies.name,
      createdAt: companies.createdAt,
      plan: subscriptions.plan,
      status: subscriptions.status,
      trialEndsAt: subscriptions.trialEndsAt,
      priceCents: subscriptions.priceCents,
    })
    .from(companies)
    .leftJoin(subscriptions, eq(subscriptions.companyId, companies.id))
    .where(eq(companies.id, id))
    .limit(1);
  const r = rows[0];
  if (!r) return null;

  const counts = await countsByCompany();
  const plan = r.plan && isPlan(r.plan) ? (r.plan as PlanId) : null;
  const userCount = counts.users.get(r.id) ?? 0;
  const status = r.status ?? "trialing";

  const recent = await db
    .select({ id: platformAuditLogs.id, operatorName: platformAuditLogs.operatorName, action: platformAuditLogs.action, detail: platformAuditLogs.detail, reason: platformAuditLogs.reason, createdAt: platformAuditLogs.createdAt })
    .from(platformAuditLogs)
    .where(eq(platformAuditLogs.targetCompanyId, id))
    .orderBy(desc(platformAuditLogs.createdAt))
    .limit(20);

  const suspend = status === "suspended"
    ? (await db
        .select({ reason: platformAuditLogs.reason })
        .from(platformAuditLogs)
        .where(and(eq(platformAuditLogs.targetCompanyId, id), eq(platformAuditLogs.action, "tenant.suspend")))
        .orderBy(desc(platformAuditLogs.createdAt))
        .limit(1))[0]?.reason ?? null
    : null;

  return {
    id: r.id,
    name: r.name,
    createdAt: r.createdAt,
    plan,
    status,
    trialEndsAt: r.trialEndsAt,
    priceCents: r.priceCents ?? null,
    users: userCount,
    userLimit: plan ? PLANS[plan].limits.users : null,
    clinics: counts.clinics.get(r.id) ?? 0,
    patients: counts.patients.get(r.id) ?? 0,
    lastActiveAt: counts.lastActive.get(r.id) ?? null,
    health: healthFlags(status, r.trialEndsAt, userCount),
    recent,
    suspendReason: suspend,
  };
}
