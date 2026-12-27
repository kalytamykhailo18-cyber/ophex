// §14.12 Preferências de notificação (servidor, NÃO "use server"): lê o pessoal e o
// padrão do papel e resolve as preferências efetivas de quem está logado.
import { and, eq, isNull, desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { notificationPrefs, notifications } from "@/db/schema";
import { resolvePrefs, DEFAULT_QUIET, type NotifPrefMap, type QuietHours } from "@/lib/notifications";
import type { CurrentUser } from "@/lib/auth";

export async function getUserPrefRow(user: CurrentUser) {
  const [row] = await db
    .select()
    .from(notificationPrefs)
    .where(and(eq(notificationPrefs.companyId, user.companyId), eq(notificationPrefs.userId, user.id)))
    .limit(1);
  return row ?? null;
}

export async function getRolePrefRow(user: CurrentUser, role: string) {
  const [row] = await db
    .select()
    .from(notificationPrefs)
    .where(and(eq(notificationPrefs.companyId, user.companyId), eq(notificationPrefs.role, role), isNull(notificationPrefs.userId)))
    .limit(1);
  return row ?? null;
}

export async function resolveUserNotifications(user: CurrentUser) {
  const [personal, roleDefault] = await Promise.all([getUserPrefRow(user), getRolePrefRow(user, user.role)]);
  const resolved = resolvePrefs(
    (personal?.prefs as NotifPrefMap) ?? null,
    (roleDefault?.prefs as NotifPrefMap) ?? null,
    user.capabilities,
    user.role,
  );
  // Horário de silêncio: pessoal tem prioridade; senão o do papel; senão o padrão.
  const quiet: QuietHours = personal
    ? { enabled: personal.quietEnabled, start: personal.quietStart, end: personal.quietEnd }
    : roleDefault
      ? { enabled: roleDefault.quietEnabled, start: roleDefault.quietStart, end: roleDefault.quietEnd }
      : DEFAULT_QUIET;
  return { resolved, quiet };
}

// Caixa de avisos no app (§4.4). Conta não lidos e lista os últimos avisos da
// pessoa. Escopo de empresa + pessoa sempre; nunca mostra aviso de outra pessoa
// nem de outro inquilino.
export async function countUnreadNotifications(user: CurrentUser): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.companyId, user.companyId), eq(notifications.userId, user.id), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

export async function listNotifications(user: CurrentUser, limit = 50, opts: { unreadOnly?: boolean } = {}) {
  const conds = [eq(notifications.companyId, user.companyId), eq(notifications.userId, user.id)];
  if (opts.unreadOnly) conds.push(isNull(notifications.readAt));
  return db
    .select()
    .from(notifications)
    .where(and(...conds))
    .orderBy(desc(notifications.createdAt))
    .limit(limit);
}

// Total de avisos não lidos de quem está logado, sem o teto de paginação — para
// que o contador da aba continue honesto mesmo além dos 100 mais recentes.
export async function unreadNotificationCount(user: CurrentUser): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.companyId, user.companyId), eq(notifications.userId, user.id), isNull(notifications.readAt)));
  return row?.n ?? 0;
}
