"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { reportPreferences } from "@/db/schema";
import { requireUser } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { ensureReportPrefs } from "@/lib/reports-server";
import { reportByKey, isRange } from "@/lib/reports";
import type { CurrentUser } from "@/lib/auth";

// Pode fixar/ver um relatório só se o papel enxerga os dados dele.
function canSee(user: CurrentUser, key: string): boolean {
  const def = reportByKey(key);
  return !!def && hasCap(user.capabilities, def.cap);
}

export async function pinReport(formData: FormData): Promise<void> {
  const user = await requireUser();
  const key = String(formData.get("key") ?? "");
  if (!canSee(user, key)) return;
  const prefs = await ensureReportPrefs(user);
  if ((prefs.pinned ?? []).includes(key)) return;
  await db.update(reportPreferences).set({ pinned: [...(prefs.pinned ?? []), key], updatedAt: new Date() }).where(eq(reportPreferences.userId, user.id));
  revalidatePath("/relatorios");
}

export async function unpinReport(formData: FormData): Promise<void> {
  const user = await requireUser();
  const key = String(formData.get("key") ?? "");
  const prefs = await ensureReportPrefs(user);
  await db.update(reportPreferences).set({ pinned: (prefs.pinned ?? []).filter((k) => k !== key), updatedAt: new Date() }).where(eq(reportPreferences.userId, user.id));
  revalidatePath("/relatorios");
}

export async function setDefaultRange(formData: FormData): Promise<void> {
  const user = await requireUser();
  const range = String(formData.get("range") ?? "");
  if (!isRange(range)) return;
  await ensureReportPrefs(user);
  await db.update(reportPreferences).set({ defaultRange: range, updatedAt: new Date() }).where(eq(reportPreferences.userId, user.id));
  revalidatePath("/relatorios");
}

export async function setDefaultClinic(formData: FormData): Promise<void> {
  const user = await requireUser();
  // Usuário preso a uma clínica não escolhe (o vínculo manda).
  if (user.clinicId) return;
  const raw = String(formData.get("clinic") ?? "");
  const clinicId = raw || null;
  await ensureReportPrefs(user);
  await db.update(reportPreferences).set({ defaultClinicId: clinicId, updatedAt: new Date() }).where(eq(reportPreferences.userId, user.id));
  revalidatePath("/relatorios");
}
