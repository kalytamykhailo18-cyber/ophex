import "server-only";
import { redirect } from "next/navigation";
import { and, eq, type SQL } from "drizzle-orm";
import { getCurrentUser, hasSessionCookie, type CurrentUser } from "@/lib/auth";
import { hasCap, CAPABILITY_LABELS, type Capability } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import type { PgColumn } from "drizzle-orm/pg-core";

// Garante um usuário autenticado em uma página/ação; se não houver, manda pro login.
export async function requireUser(): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) {
    // Distingue sessão expirada/revogada (havia cookie, mas não resolve mais um
    // usuário — token expirado, inválido ou tokenVersion revogada) de uma visita
    // sem login: no primeiro caso o login avisa "sua sessão expirou" (§73), em vez
    // de deixar a pessoa adivinhar por que caiu na tela de entrada e perdeu a ação.
    if (await hasSessionCookie()) redirect("/login?motivo=sessao");
    redirect("/login");
  }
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
 * Exige que o usuário possua uma capacidade (RBAC). Se não tiver, manda para a
 * tela de acesso negado (nunca um 404 em branco), conforme a especificação.
 * Páginas chamam isto logo após obter o usuário.
 */
export async function requireCap(user: CurrentUser, cap: Capability): Promise<void> {
  if (!hasCap(user.capabilities, cap)) {
    const label = CAPABILITY_LABELS[cap]?.title ?? cap;
    await logAudit(user, {
      action: "access.denied",
      targetType: "capability",
      targetLabel: cap,
      detail: `Tentou acessar "${label}" sem permissão.`,
    });
    redirect("/sem-permissao");
  }
}

/**
 * Enforce a capability inside a server action or route handler (a write path).
 * Unlike requireCap, this throws instead of redirecting: a mutation reached by a
 * role that lacks the capability is a forbidden request, not a navigation. The UI
 * never offers these actions to a disallowed role, so this is defense in depth.
 * Async so the denied attempt is reliably recorded before the throw unwinds.
 */
export async function assertCap(user: CurrentUser, cap: Capability): Promise<void> {
  if (!hasCap(user.capabilities, cap)) {
    const label = CAPABILITY_LABELS[cap]?.title ?? cap;
    await logAudit(user, {
      action: "access.denied",
      targetType: "capability",
      targetLabel: cap,
      detail: `Tentou executar uma ação de "${label}" sem permissão.`,
    });
    throw new Error("Acesso negado para esta ação.");
  }
}

/**
 * Filtro de inquilino. SEMPRE restringe pela empresa do usuário. Se o usuário
 * estiver preso a uma clínica (clinicId != null), restringe também pela clínica.
 * Donos e admins sem clínica fixa enxergam todas as clínicas da própria empresa,
 * nunca de outra empresa.
 */
// Escopo mínimo para filtrar por empresa (e clínica). O CurrentUser inteiro é
// aceito, mas também um escopo sem usuário autenticado (ex.: agendamento online).
export type TenantScope = { companyId: string; clinicId: string | null };
export function tenantFilter(
  user: TenantScope,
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
