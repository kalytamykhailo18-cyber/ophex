import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { platformOperators } from "@/db/schema";
import type { OperatorRole } from "@/lib/platform/rbac";

// Sessão do back-office: cookie, segredo e namespace próprios, separados da
// sessão de inquilino (mf_session). O claim typ="operator" garante que um token
// de inquilino nunca seja aceito aqui e vice-versa, mesmo se o cookie vazasse.
const COOKIE = "ophex_op";
const MAX_AGE = 60 * 60 * 8; // 8 horas: sessão de operador é mais curta.

function getSecret() {
  const s = process.env.SESSION_SECRET;
  if (!s) throw new Error("SESSION_SECRET ausente no ambiente");
  return new TextEncoder().encode(s);
}

export async function verifyOperatorPassword(pw: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pw, hash);
}

// Hash "fantasma" (bcrypt, mesmo custo do real) para equalizar o tempo de resposta
// do login de operador quando NÃO há conta a verificar (e-mail inexistente ou conta
// inativa). É o login mais privilegiado do sistema: sem isto, essas falhas retornam
// na hora enquanto uma senha errada de conta real espera o bcrypt — a diferença de
// tempo revela quais e-mails têm conta de operador (enumeração), apesar da mensagem
// genérica. Mesmo padrão do dummyVerifyPassword do login de inquilino (INC1563).
// Gerado uma vez no carregamento do módulo (custo único, string fixa não secreta).
const DUMMY_OPERATOR_HASH = bcrypt.hashSync("ophex-operator-timing-equalizer-placeholder", 10);
export async function dummyVerifyOperatorPassword(pw: string): Promise<void> {
  try {
    await bcrypt.compare(pw, DUMMY_OPERATOR_HASH);
  } catch {
    /* ignora: só queima tempo equivalente ao verifyOperatorPassword real */
  }
}

export async function createOperatorSession(operatorId: string, tokenVersion: number): Promise<void> {
  const token = await new SignJWT({ sub: operatorId, ver: tokenVersion, typ: "operator" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("8h")
    .sign(getSecret());
  const c = await cookies();
  c.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    // Escopo restrito ao back-office: o cookie nem é enviado ao app do inquilino.
    path: "/operador",
    maxAge: MAX_AGE,
  });
}

export async function destroyOperatorSession(): Promise<void> {
  const c = await cookies();
  c.delete(COOKIE);
}

export async function revokeOperatorSessions(operatorId: string): Promise<number> {
  const rows = await db
    .update(platformOperators)
    .set({ tokenVersion: sql`${platformOperators.tokenVersion} + 1` })
    .where(eq(platformOperators.id, operatorId))
    .returning({ tokenVersion: platformOperators.tokenVersion });
  return rows[0]?.tokenVersion ?? 0;
}

async function getClaims(): Promise<{ sub: string; ver: number } | null> {
  const c = await cookies();
  const token = c.get(COOKIE)?.value;
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, getSecret());
    if (typeof payload.sub !== "string" || payload.typ !== "operator") return null;
    const ver = typeof payload.ver === "number" ? payload.ver : 0;
    return { sub: payload.sub, ver };
  } catch {
    return null;
  }
}

export type CurrentOperator = {
  id: string;
  name: string;
  email: string;
  role: OperatorRole;
};

export async function getCurrentOperator(): Promise<CurrentOperator | null> {
  const claims = await getClaims();
  if (!claims) return null;
  const rows = await db
    .select({ id: platformOperators.id, name: platformOperators.name, email: platformOperators.email, role: platformOperators.role, active: platformOperators.active, tokenVersion: platformOperators.tokenVersion })
    .from(platformOperators)
    .where(eq(platformOperators.id, claims.sub))
    .limit(1);
  const o = rows[0];
  if (!o || !o.active) return null;
  if (o.tokenVersion !== claims.ver) return null;
  return { id: o.id, name: o.name, email: o.email, role: o.role };
}

// Guarda de página do back-office: sem operador válido, volta ao login dele
// (nunca ao login do inquilino).
export async function requireOperator(): Promise<CurrentOperator> {
  const op = await getCurrentOperator();
  if (!op) redirect("/operador/login");
  return op;
}
