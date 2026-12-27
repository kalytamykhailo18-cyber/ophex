"use server";

import { and, eq, inArray, isNull } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/db";
import { dashboardLayouts, users } from "@/db/schema";
import type { Role } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { isTileKey, canSeeTile, tileDef } from "@/lib/dashboard";
import { defaultCapabilitiesFor } from "@/lib/rbac";

const CFG = "/dashboard/personalizar";
const ret = (extra?: string) => redirect(`${CFG}${extra ? `?${extra}` : ""}`);

function parseTiles(fd: FormData): string[] {
  return String(fd.get("tiles") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => isTileKey(s))
    .filter((v, i, a) => a.indexOf(v) === i)
    .slice(0, 20);
}

// Só grava blocos que a pessoa/papel realmente pode ver (defesa no servidor).
function sanitizeFor(tiles: string[], caps: string[], role: string): string[] {
  return tiles.filter((k) => {
    const def = tileDef(k);
    return def ? canSeeTile(def, caps, role) : false;
  });
}

// ---- Layout pessoal (qualquer usuário, dentro dos limites do papel) ---------
export async function saveUserLayout(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "dashboard.view");
  const tiles = sanitizeFor(parseTiles(formData), user.capabilities, user.role);
  await db
    .insert(dashboardLayouts)
    .values({ companyId: user.companyId, userId: user.id, role: null, tiles })
    .onConflictDoUpdate({ target: dashboardLayouts.userId, set: { tiles, updatedAt: new Date() } });
  await logAudit(user, { action: "dashboard.personalize", targetType: "dashboard", targetId: user.id, detail: "Personalizou o próprio painel." });
  revalidatePath("/dashboard");
  revalidatePath(CFG);
  ret("saved=1");
}

export async function resetUserLayout(): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "dashboard.view");
  // Só registra na auditoria quando havia de fato um layout pessoal a restaurar;
  // sem o RETURNING, um reset sobre quem já está no padrão gravaria uma entrada
  // falsa ("Restaurou o painel para o padrão") sem nada ter mudado.
  const removed = await db
    .delete(dashboardLayouts)
    .where(and(eq(dashboardLayouts.companyId, user.companyId), eq(dashboardLayouts.userId, user.id)))
    .returning({ id: dashboardLayouts.id });
  if (removed.length) {
    await logAudit(user, { action: "dashboard.reset", targetType: "dashboard", targetId: user.id, detail: "Restaurou o painel para o padrão." });
    revalidatePath("/dashboard");
    revalidatePath(CFG);
  }
  ret("reset=1");
}

// ---- Padrão do papel (admin/dono) ------------------------------------------
const ROLES = ["owner", "admin", "manager", "doctor", "secretary"];

export async function saveRoleDefault(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, "settings.view");
  if (user.role !== "owner" && user.role !== "admin") return redirect("/sem-permissao");
  const role = String(formData.get("role") ?? "");
  if (!ROLES.includes(role)) return ret("err=role");
  // Sanea pelas capabilities efetivas do papel (um padrão nunca inclui bloco que
  // o papel não acessa — spec 14.5).
  const roleCaps = defaultCapabilitiesFor(role as Role) as unknown as string[];
  const tiles = sanitizeFor(parseTiles(formData), roleCaps, role);
  await db
    .insert(dashboardLayouts)
    .values({ companyId: user.companyId, role, userId: null, tiles })
    .onConflictDoUpdate({ target: [dashboardLayouts.companyId, dashboardLayouts.role], set: { tiles, updatedAt: new Date() } });

  // Opcional: aplicar a quem já personalizou (apaga os layouts pessoais do papel).
  let applied = 0;
  if (String(formData.get("applyToPersonalized") ?? "") === "on") {
    const roleUsers = await db.select({ id: users.id }).from(users).where(and(eq(users.companyId, user.companyId), eq(users.role, role as Role)));
    const ids = roleUsers.map((u) => u.id);
    if (ids.length) {
      const del = await db
        .delete(dashboardLayouts)
        .where(and(eq(dashboardLayouts.companyId, user.companyId), isNull(dashboardLayouts.role), inArray(dashboardLayouts.userId, ids)))
        .returning({ id: dashboardLayouts.id });
      applied = del.length;
    }
  }
  await logAudit(user, { action: "dashboard.role_default", targetType: "dashboard", targetLabel: role, detail: `Definiu o painel padrão do papel ${role}${applied ? ` e aplicou a ${applied} pessoa(s) que haviam personalizado` : ""}.` });
  revalidatePath("/dashboard");
  revalidatePath(CFG);
  ret(`role=${role}&savedrole=1`);
}
