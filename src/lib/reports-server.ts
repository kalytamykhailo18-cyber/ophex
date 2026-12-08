// Helper de servidor (NÃO é "use server"): carrega/garante as preferências de
// relatórios do usuário e registra o "visto recentemente". Chamado pelas páginas.
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { reportPreferences } from "@/db/schema";
import { MAX_RECENT, reportByKey } from "@/lib/reports";
import type { ReportPreferences } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export async function ensureReportPrefs(user: CurrentUser): Promise<ReportPreferences> {
  const [row] = await db.select().from(reportPreferences).where(eq(reportPreferences.userId, user.id)).limit(1);
  if (row) return row;
  const [created] = await db
    .insert(reportPreferences)
    .values({ userId: user.id, companyId: user.companyId, pinned: [], recent: [], defaultRange: "30d" })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  // Corrida: alguém inseriu entre o select e o insert — relê.
  const [again] = await db.select().from(reportPreferences).where(eq(reportPreferences.userId, user.id)).limit(1);
  return again;
}

// Marca um relatório como visto recentemente (topo da lista, sem repetir, capado).
// Só registra chaves conhecidas e já disponíveis.
export async function recordRecent(user: CurrentUser, key: string): Promise<void> {
  const def = reportByKey(key);
  if (!def || !def.available) return;
  const prefs = await ensureReportPrefs(user);
  const next = [key, ...(prefs.recent ?? []).filter((k) => k !== key)].slice(0, MAX_RECENT);
  await db.update(reportPreferences).set({ recent: next, updatedAt: new Date() }).where(eq(reportPreferences.userId, user.id));
}
