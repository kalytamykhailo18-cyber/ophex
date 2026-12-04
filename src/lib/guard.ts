import "server-only";
import { redirect } from "next/navigation";
import { and, eq, type SQL } from "drizzle-orm";
import { getCurrentUser, type CurrentUser } from "@/lib/auth";
import type { PgColumn } from "drizzle-orm/pg-core";

// Garante um usuário autenticado em uma página/ação; se não houver, manda pro login.
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

// Garante que o usuário tenha um dos papéis permitidos.
export async function requireRole(
  roles: CurrentUser["role"][],
): Promise<CurrentUser> {
  const user = await requireUser();
  if (!roles.includes(user.role)) redirect("/dashboard");
  return user;
}

/**
 * Filtro de inquilino. SEMPRE restringe pela empresa do usuário. Se o usuário
 * estiver preso a uma clínica (clinicId != null), restringe também pela clínica.
 * Donos e admins sem clínica fixa enxergam todas as clínicas da própria empresa,
 * nunca de outra empresa.
 */
export function tenantFilter(
  user: CurrentUser,
  companyCol: PgColumn,
  clinicCol: PgColumn,
): SQL {
  const base = eq(companyCol, user.companyId);
  if (user.clinicId) {
    return and(base, eq(clinicCol, user.clinicId))!;
  }
  return base;
}

// Valida que uma clínica alvo pertence ao escopo do usuário (para gravações).
export function assertClinicInScope(user: CurrentUser, clinicId: string): boolean {
  if (user.clinicId) return user.clinicId === clinicId;
  return true; // dono/admin: qualquer clínica da própria empresa (companyId já validado na query)
}
