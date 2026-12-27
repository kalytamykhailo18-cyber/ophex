"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, isNull, isNotNull, or } from "drizzle-orm";
import { db } from "@/db";
import { platformAnnouncements, featureFlags } from "@/db/schema";
import { requireOperator } from "@/lib/platform/auth";
import { canOp, type OperatorCapability } from "@/lib/platform/rbac";
import { logPlatformAudit } from "@/lib/platform/audit";
import {
  ANNOUNCEMENT_LEVELS,
  FLAG_STATES,
  TENANT_ROLES,
  TARGET_PLANS,
  sanitizeTargets,
  slugifyFlagKey,
  type AnnouncementLevel,
  type FlagState,
} from "@/lib/platform/rollout";

const LANC = "/operador/lancamentos";
const PLAN_KEYS = TARGET_PLANS.map((p) => p.key);

async function requireCap(cap: OperatorCapability, label: string) {
  const op = await requireOperator();
  if (!canOp(op.role, cap)) {
    await logPlatformAudit(op, { action: "access.denied", targetType: "capability", targetLabel: label, detail: `Tentou ${label} sem permissão.` });
    throw new Error("Acesso negado.");
  }
  return op;
}

// --- Anúncios ----------------------------------------------------------------

export async function createAnnouncement(formData: FormData): Promise<void> {
  const op = await requireCap("platform.rollout", "criar um anúncio");
  const title = String(formData.get("title") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const levelRaw = String(formData.get("level") ?? "info");
  const level: AnnouncementLevel = (ANNOUNCEMENT_LEVELS as string[]).includes(levelRaw) ? (levelRaw as AnnouncementLevel) : "info";
  const targetPlans = sanitizeTargets(formData.getAll("plans").map(String), PLAN_KEYS);
  const targetRoles = sanitizeTargets(formData.getAll("roles").map(String), TENANT_ROLES);
  if (!title || !body) redirect(`${LANC}?err=anuncio`);

  const publishNow = formData.get("publish") === "on";
  await db.insert(platformAnnouncements).values({
    title,
    body,
    level,
    targetPlans,
    targetRoles,
    publishedAt: publishNow ? new Date() : null,
    createdByName: op.name,
  });

  await logPlatformAudit(op, { action: "announcement.create", targetType: "announcement", targetLabel: title, detail: `Criou o anúncio “${title}”${publishNow ? " e publicou" : " como rascunho"}.` });
  revalidatePath(LANC);
  redirect(`${LANC}?saved=${publishNow ? "anuncio-publicado" : "anuncio-criado"}`);
}

export async function publishAnnouncement(formData: FormData): Promise<void> {
  const op = await requireCap("platform.rollout", "publicar um anúncio");
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(LANC);
  const row = (await db.select({ title: platformAnnouncements.title }).from(platformAnnouncements).where(eq(platformAnnouncements.id, id)).limit(1))[0];
  if (!row) redirect(LANC);

  // Publicar = tornar o anúncio visível ao inquilino. Gate (+ RETURNING): só age se
  // AINDA não está no ar — rascunho (publishedAt null) OU arquivado (republicar
  // desarquiva). Se já está publicado e não arquivado, é no-op: não re-carimba
  // publishedAt (o que jogaria o anúncio de volta ao topo da lista do inquilino,
  // ordenada por publishedAt desc em getActiveAnnouncements) nem grava uma 2a trilha
  // "Publicou" num duplo-clique (artefato de compliance), como os demais handlers do
  // back-office. Só o vencedor audita.
  const published = await db
    .update(platformAnnouncements)
    .set({ publishedAt: new Date(), archivedAt: null, updatedAt: new Date() })
    .where(and(eq(platformAnnouncements.id, id), or(isNull(platformAnnouncements.publishedAt), isNotNull(platformAnnouncements.archivedAt))))
    .returning({ id: platformAnnouncements.id });
  if (published.length > 0) {
    await logPlatformAudit(op, { action: "announcement.publish", targetType: "announcement", targetLabel: row.title, detail: `Publicou o anúncio “${row.title}”.` });
  }
  revalidatePath(LANC);
  redirect(`${LANC}?saved=anuncio-publicado`);
}

export async function archiveAnnouncement(formData: FormData): Promise<void> {
  const op = await requireCap("platform.rollout", "arquivar um anúncio");
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(LANC);
  const row = (await db.select({ title: platformAnnouncements.title }).from(platformAnnouncements).where(eq(platformAnnouncements.id, id)).limit(1))[0];
  if (!row) redirect(LANC);

  // Gate em NÃO arquivado (isNull(archivedAt)) + RETURNING: arquivar de novo num
  // duplo-clique não re-carimba archivedAt nem grava uma 2a trilha "Arquivou". Só o
  // vencedor audita; o estado final é idempotente de qualquer forma.
  const archived = await db
    .update(platformAnnouncements)
    .set({ archivedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(platformAnnouncements.id, id), isNull(platformAnnouncements.archivedAt)))
    .returning({ id: platformAnnouncements.id });
  if (archived.length > 0) {
    await logPlatformAudit(op, { action: "announcement.archive", targetType: "announcement", targetLabel: row.title, detail: `Arquivou o anúncio “${row.title}”.` });
  }
  revalidatePath(LANC);
  redirect(`${LANC}?saved=anuncio-arquivado`);
}

// --- Feature flags -----------------------------------------------------------

export async function createFlag(formData: FormData): Promise<void> {
  const op = await requireCap("platform.rollout", "criar uma feature flag");
  const label = String(formData.get("label") ?? "").trim();
  const rawKey = String(formData.get("key") ?? "").trim();
  const key = slugifyFlagKey(rawKey || label);
  const description = String(formData.get("description") ?? "").trim();
  const tenantLabel = String(formData.get("tenantLabel") ?? "").trim() || null;
  if (!label || !key) redirect(`${LANC}?err=flag`);

  const existing = (await db.select({ id: featureFlags.id }).from(featureFlags).where(eq(featureFlags.key, key)).limit(1))[0];
  if (existing) redirect(`${LANC}?err=flag-duplicada`);

  await db.insert(featureFlags).values({ key, label, description, tenantLabel, state: "off", updatedByName: op.name });
  await logPlatformAudit(op, { action: "flag.create", targetType: "flag", targetLabel: key, detail: `Criou a flag ${key} (${label}).` });
  revalidatePath(LANC);
  redirect(`${LANC}?saved=flag-criada`);
}

export async function setFlagRollout(formData: FormData): Promise<void> {
  const op = await requireCap("platform.rollout", "alterar a liberação de uma flag");
  const id = String(formData.get("id") ?? "");
  const stateRaw = String(formData.get("state") ?? "");
  if (!id) redirect(LANC);
  if (!(FLAG_STATES as string[]).includes(stateRaw)) redirect(`${LANC}?err=flag-estado`);
  const state = stateRaw as FlagState;
  const row = (await db.select({ key: featureFlags.key }).from(featureFlags).where(eq(featureFlags.id, id)).limit(1))[0];
  if (!row) redirect(LANC);

  const targetPlans = sanitizeTargets(formData.getAll("plans").map(String), PLAN_KEYS);
  const targetCompanyIds = formData.getAll("companies").map(String).filter(Boolean);

  await db.update(featureFlags).set({ state, targetPlans, targetCompanyIds, updatedByName: op.name, updatedAt: new Date() }).where(eq(featureFlags.id, id));
  await logPlatformAudit(op, { action: "flag.rollout", targetType: "flag", targetLabel: row.key, detail: `Mudou a flag ${row.key} para “${state}”.` });
  revalidatePath(LANC);
  redirect(`${LANC}?saved=flag-atualizada`);
}

// Kill-switch de um clique: desliga em todos na hora, sem mexer no alvo (spec 15.6).
export async function killFlag(formData: FormData): Promise<void> {
  const op = await requireCap("platform.rollout", "acionar o kill-switch de uma flag");
  const id = String(formData.get("id") ?? "");
  if (!id) redirect(LANC);
  const row = (await db.select({ key: featureFlags.key }).from(featureFlags).where(eq(featureFlags.id, id)).limit(1))[0];
  if (!row) redirect(LANC);

  await db.update(featureFlags).set({ state: "killed", updatedByName: op.name, updatedAt: new Date() }).where(eq(featureFlags.id, id));
  await logPlatformAudit(op, { action: "flag.kill", targetType: "flag", targetLabel: row.key, detail: `Acionou o kill-switch da flag ${row.key}.` });
  revalidatePath(LANC);
  redirect(`${LANC}?saved=flag-kill`);
}
