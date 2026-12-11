// §14.5 Painel (servidor, NÃO "use server"): lê o layout pessoal e o padrão do
// papel e resolve a ordem final de blocos para o painel de quem está logado.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { dashboardLayouts } from "@/db/schema";
import { resolveTileOrder, type TileKey } from "@/lib/dashboard";
import type { CurrentUser } from "@/lib/auth";

export async function getUserLayout(user: CurrentUser): Promise<string[] | null> {
  const [row] = await db
    .select({ tiles: dashboardLayouts.tiles })
    .from(dashboardLayouts)
    .where(and(eq(dashboardLayouts.companyId, user.companyId), eq(dashboardLayouts.userId, user.id)))
    .limit(1);
  return row?.tiles ?? null;
}

export async function getRoleDefault(user: CurrentUser, role: string): Promise<string[] | null> {
  const [row] = await db
    .select({ tiles: dashboardLayouts.tiles })
    .from(dashboardLayouts)
    .where(and(eq(dashboardLayouts.companyId, user.companyId), eq(dashboardLayouts.role, role), isNull(dashboardLayouts.userId)))
    .limit(1);
  return row?.tiles ?? null;
}

// Ordem final de blocos do painel de quem está logado (pessoal → papel → sistema).
export async function resolveDashboard(user: CurrentUser): Promise<TileKey[]> {
  const [personal, roleDefault] = await Promise.all([getUserLayout(user), getRoleDefault(user, user.role)]);
  return resolveTileOrder(personal, roleDefault, user.capabilities, user.role);
}
