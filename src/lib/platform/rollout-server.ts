import "server-only";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { platformAnnouncements, featureFlags, subscriptions } from "@/db/schema";
import { announcementMatches, evalFlag, type FlagState, type AnnouncementLevel } from "@/lib/platform/rollout";
import { isPlan, type PlanId } from "@/lib/billing";

export type AnnouncementRow = {
  id: string;
  title: string;
  body: string;
  level: AnnouncementLevel;
  targetPlans: string[];
  targetRoles: string[];
  publishedAt: Date | null;
  archivedAt: Date | null;
  createdByName: string;
  createdAt: Date;
};

export type FlagRow = {
  id: string;
  key: string;
  label: string;
  description: string;
  state: FlagState;
  targetPlans: string[];
  targetCompanyIds: string[];
  tenantLabel: string | null;
  updatedByName: string;
  updatedAt: Date;
};

// --- Back-office -------------------------------------------------------------

export async function listAnnouncements(): Promise<AnnouncementRow[]> {
  const rows = await db.select().from(platformAnnouncements).orderBy(desc(platformAnnouncements.createdAt));
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    body: r.body,
    level: r.level,
    targetPlans: r.targetPlans,
    targetRoles: r.targetRoles,
    publishedAt: r.publishedAt,
    archivedAt: r.archivedAt,
    createdByName: r.createdByName,
    createdAt: r.createdAt,
  }));
}

export async function listFeatureFlags(): Promise<FlagRow[]> {
  const rows = await db.select().from(featureFlags).orderBy(desc(featureFlags.updatedAt));
  return rows.map((r) => ({
    id: r.id,
    key: r.key,
    label: r.label,
    description: r.description,
    state: r.state,
    targetPlans: r.targetPlans,
    targetCompanyIds: r.targetCompanyIds,
    tenantLabel: r.tenantLabel,
    updatedByName: r.updatedByName,
    updatedAt: r.updatedAt,
  }));
}

// --- Lado do inquilino -------------------------------------------------------

async function tenantPlan(companyId: string): Promise<PlanId | null> {
  const r = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, companyId)).limit(1);
  const p = r[0]?.plan;
  return p && isPlan(p) ? (p as PlanId) : null;
}

export type TenantUpdate = { id: string; title: string; body: string; level: AnnouncementLevel; publishedAt: Date | null };

// Anúncios ativos para o inquilino: publicados, não arquivados e que casam com o
// plano da empresa e o papel do usuário (spec 15.6).
export async function getActiveAnnouncements(companyId: string, role: string): Promise<TenantUpdate[]> {
  const plan = await tenantPlan(companyId);
  const rows = await db
    .select()
    .from(platformAnnouncements)
    .where(and(isNotNull(platformAnnouncements.publishedAt), isNull(platformAnnouncements.archivedAt)))
    .orderBy(desc(platformAnnouncements.publishedAt));
  return rows
    .filter((r) => announcementMatches(r.targetPlans, r.targetRoles, { plan, role }))
    .map((r) => ({ id: r.id, title: r.title, body: r.body, level: r.level, publishedAt: r.publishedAt }));
}

export type TenantFeature = { key: string; label: string };

// Recursos em teste habilitados para o inquilino (spec 15.6): flags ligadas para
// ele (on/cohort) que têm rótulo visível ao inquilino. killed/off não aparecem.
export async function getEnabledTenantFeatures(companyId: string): Promise<TenantFeature[]> {
  const plan = await tenantPlan(companyId);
  const rows = await db.select().from(featureFlags).where(isNotNull(featureFlags.tenantLabel));
  return rows
    .filter((r) => evalFlag(r.state, r.targetPlans, r.targetCompanyIds, { plan, companyId }))
    .map((r) => ({ key: r.key, label: r.tenantLabel ?? r.label }));
}

// Avalia uma flag específica para um inquilino (para gating programático no app).
export async function isFeatureEnabled(key: string, companyId: string): Promise<boolean> {
  const r = await db.select().from(featureFlags).where(eq(featureFlags.key, key)).limit(1);
  const f = r[0];
  if (!f) return false;
  const plan = await tenantPlan(companyId);
  return evalFlag(f.state, f.targetPlans, f.targetCompanyIds, { plan, companyId });
}
