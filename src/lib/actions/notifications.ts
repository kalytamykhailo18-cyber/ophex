"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { notificationPrefs } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { visibleEvents, isCriticalFor, type NotifPrefMap } from "@/lib/notifications";
import { defaultCapabilitiesFor } from "@/lib/rbac";
import type { Role } from "@/db/schema";

const CFG = "/conta/notificacoes";
const ret = (extra?: string) => redirect(`${CFG}${extra ? `?${extra}` : ""}`);

const on = (fd: FormData, k: string) => String(fd.get(k) ?? "") === "on";

// Lê as preferências por evento do formulário, limitado aos eventos visíveis ao
// escopo (caps/papel). Eventos críticos mantêm o canal no app ligado.
function readPrefs(fd: FormData, caps: string[], role: string): NotifPrefMap {
  const out: NotifPrefMap = {};
  for (const ev of visibleEvents(caps, role)) {
    const critical = isCriticalFor(ev, role);
    out[ev.key] = { inapp: critical ? true : on(fd, `ev_${ev.key}_inapp`), email: on(fd, `ev_${ev.key}_email`) };
  }
  return out;
}

function readQuiet(fd: FormData) {
  const hhmm = (v: string, def: string) => (/^\d{2}:\d{2}$/.test(v) ? v : def);
  return {
    quietEnabled: on(fd, "quietEnabled"),
    quietStart: hhmm(String(fd.get("quietStart") ?? ""), "21:00"),
    quietEnd: hhmm(String(fd.get("quietEnd") ?? ""), "07:00"),
  };
}

export async function saveNotificationPrefs(formData: FormData): Promise<void> {
  const user = await requireUser();
  const prefs = readPrefs(formData, user.capabilities, user.role);
  const quiet = readQuiet(formData);
  const values = { companyId: user.companyId, userId: user.id, role: null, prefs, ...quiet, updatedAt: new Date() };
  await db
    .insert(notificationPrefs)
    .values(values)
    .onConflictDoUpdate({ target: notificationPrefs.userId, set: { prefs, ...quiet, updatedAt: new Date() } });
  await logAudit(user, { action: "notifications.save", targetType: "notification_prefs", targetId: user.id, detail: "Atualizou as próprias preferências de notificação." });
  revalidatePath(CFG);
  ret("saved=1");
}

export async function resetNotificationPrefs(): Promise<void> {
  const user = await requireUser();
  // Só audita quando havia de fato preferências pessoais a restaurar; sem o
  // RETURNING, um reset sobre quem já está no padrão (sem linha pessoal) gravava uma
  // trilha falsa "Restaurou as preferências" sem nada mudar (mesmo gap de
  // resetUserLayout em dashboard.ts).
  const removed = await db
    .delete(notificationPrefs)
    .where(and(eq(notificationPrefs.companyId, user.companyId), eq(notificationPrefs.userId, user.id)))
    .returning({ id: notificationPrefs.id });
  if (removed.length) {
    await logAudit(user, { action: "notifications.reset", targetType: "notification_prefs", targetId: user.id, detail: "Restaurou as preferências de notificação para o padrão." });
    revalidatePath(CFG);
  }
  ret("reset=1");
}

const ROLES = ["admin", "manager", "doctor", "secretary"];

export async function saveRoleNotificationDefault(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (user.role !== "owner" && user.role !== "admin") return redirect("/sem-permissao");
  const role = String(formData.get("role") ?? "");
  if (!ROLES.includes(role)) return ret("err=role");
  const roleCaps = defaultCapabilitiesFor(role as Role) as unknown as string[];
  const prefs = readPrefs(formData, roleCaps, role);
  const quiet = readQuiet(formData);
  const values = { companyId: user.companyId, role, userId: null, prefs, ...quiet, updatedAt: new Date() };
  await db
    .insert(notificationPrefs)
    .values(values)
    .onConflictDoUpdate({ target: [notificationPrefs.companyId, notificationPrefs.role], set: { prefs, ...quiet, updatedAt: new Date() } });
  await logAudit(user, { action: "notifications.role_default", targetType: "notification_prefs", targetLabel: role, detail: `Definiu o padrão de notificações do papel ${role}.` });
  revalidatePath(CFG);
  ret(`role=${role}&savedrole=1`);
}
