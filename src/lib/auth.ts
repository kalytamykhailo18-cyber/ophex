import "server-only";
import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users, companies, roles } from "@/db/schema";
import type { Role } from "@/db/schema";
import {
  ALL_CAPABILITIES,
  defaultCapabilitiesFor,
  sanitizeCapabilities,
  type Capability,
} from "@/lib/rbac";

const COOKIE = "mf_session";
const MAX_AGE = 60 * 60 * 24 * 7; // 7 dias

function getSecret() {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("SESSION_SECRET ausente no ambiente");
  return new TextEncoder().encode(s);
}

export async function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 10);
}

export async function verifyPassword(pw: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pw, hash);
}

// Hash "fantasma" (bcrypt, mesmo custo do real) usado para equalizar o tempo de
// resposta do login quando NÃO há conta a verificar (e-mail inexistente ou conta
// inativa). Sem isto, essas falhas retornam na hora enquanto uma senha errada de
// conta real espera o bcrypt — a diferença de tempo revela quais e-mails têm conta
// (enumeração de usuários), apesar da mensagem de erro ser genérica. Gerado uma vez
// no carregamento do módulo (custo único, string fixa não secreta).
const DUMMY_HASH = bcrypt.hashSync("ophex-timing-equalizer-placeholder", 10);
export async function dummyVerifyPassword(pw: string): Promise<void> {
  try {
    await bcrypt.compare(pw, DUMMY_HASH);
  } catch {
    /* ignora: só queima tempo equivalente ao verifyPassword real */
  }
}

export async function createSession(userId: string, tokenVersion: number): Promise<void> {
  const token = await new SignJWT({ sub: userId, ver: tokenVersion })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(getSecret());

  const c = await cookies();
  c.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export async function destroySession(): Promise<void> {
  const c = await cookies();
  c.delete(COOKIE);
}

// Revoga todas as sessões existentes de um usuário incrementando sua versão de
// token. Devolve a nova versão (útil para reemitir o cookie da sessão atual).
export async function revokeSessions(userId: string): Promise<number> {
  const rows = await db
    .update(users)
    .set({ tokenVersion: sql`${users.tokenVersion} + 1` })
    .where(eq(users.id, userId))
    .returning({ tokenVersion: users.tokenVersion });
  return rows[0]?.tokenVersion ?? 0;
}

async function getSessionClaims(): Promise<{ sub: string; ver: number } | null> {
  const c = await cookies();
  const token = c.get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSecret());
    if (typeof payload.sub !== "string") return null;
    // Tokens antigos (anteriores à revogação) não têm "ver": tratamos como 0,
    // que casa com o padrão do banco, para não deslogar todo mundo no deploy.
    const ver = typeof payload.ver === "number" ? payload.ver : 0;
    return { sub: payload.sub, ver };
  } catch {
    return null;
  }
}

// Há um cookie de sessão presente? (independente de ele ainda resolver um
// usuário). Usado pelos guards para distinguir uma sessão expirada/revogada — o
// cookie existe mas não resolve mais — de uma visita sem login, e assim avisar
// "sua sessão expirou" só no primeiro caso (§73).
export async function hasSessionCookie(): Promise<boolean> {
  const c = await cookies();
  return Boolean(c.get(COOKIE)?.value);
}

export type CurrentUser = {
  id: string;
  name: string;
  email: string;
  role: Role;
  companyId: string;
  companyName: string;
  clinicId: string | null;
  customRoleId: string | null;
  customRoleName: string | null;
  // The effective, resolved capability set this user may act on. Guards check
  // this, never the raw base role. See resolveCapabilities below.
  capabilities: Capability[];
  // Whether the company finished the onboarding wizard. The app gate sends an
  // owner/admin of an unfinished company to /onboarding (Fase 0, §4).
  onboardingComplete: boolean;
  // Whether this user has seen (completed or skipped) the first-run welcome
  // tour (§144). New users start false and are shown the tour once.
  welcomeTourSeen: boolean;
};

// Resolve the effective capabilities for a user:
//  - owner: always the full set, so an account can never be locked out of its
//    own administration, whatever custom role might be attached.
//  - a user with a custom role: exactly that role's (sanitized) capability list.
//  - otherwise: the default set for the base role.
export function resolveCapabilities(
  role: Role,
  customRoleCaps: string[] | null,
): Capability[] {
  if (role === "owner") return [...ALL_CAPABILITIES];
  if (customRoleCaps) return sanitizeCapabilities(customRoleCaps);
  return defaultCapabilitiesFor(role);
}

export async function getCurrentUser(): Promise<CurrentUser | null> {
  const claims = await getSessionClaims();
  if (!claims) return null;

  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      role: users.role,
      active: users.active,
      tokenVersion: users.tokenVersion,
      companyId: users.companyId,
      companyName: companies.name,
      onboardingCompletedAt: companies.onboardingCompletedAt,
      clinicId: users.clinicId,
      customRoleId: users.customRoleId,
      customRoleName: roles.name,
      customRoleCaps: roles.capabilities,
      welcomeTourSeen: users.welcomeTourSeen,
    })
    .from(users)
    .innerJoin(companies, eq(users.companyId, companies.id))
    .leftJoin(roles, eq(users.customRoleId, roles.id))
    .where(eq(users.id, claims.sub))
    .limit(1);

  const u = rows[0];
  if (!u || !u.active) return null;
  // Sessão revogada: o token foi emitido antes de uma troca de senha.
  if (u.tokenVersion !== claims.ver) return null;

  // A customRoleId could dangle (role deleted via a race); only honor the custom
  // set when the joined role actually resolved.
  const customCaps = u.customRoleId && u.customRoleCaps ? u.customRoleCaps : null;

  return {
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    companyId: u.companyId,
    companyName: u.companyName,
    clinicId: u.clinicId,
    customRoleId: u.customRoleId ?? null,
    customRoleName: u.customRoleId ? u.customRoleName ?? null : null,
    capabilities: resolveCapabilities(u.role, customCaps),
    onboardingComplete: u.onboardingCompletedAt !== null,
    welcomeTourSeen: u.welcomeTourSeen,
  };
}
