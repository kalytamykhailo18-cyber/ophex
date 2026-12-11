// §14.9 Respostas rápidas (servidor, NÃO "use server"): lista as respostas que a
// pessoa enxerga (as compartilhadas da clínica + as próprias pessoais), busca por
// atalho/texto e checa colisão de atalho dentro do escopo certo.
import { and, asc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { quickReplies } from "@/db/schema";
import type { QuickReply } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

// Visibilidade: compartilhadas (da empresa) + pessoais de quem está logado.
function visibleCond(user: CurrentUser): SQL {
  return and(
    eq(quickReplies.companyId, user.companyId),
    or(eq(quickReplies.scope, "shared"), and(eq(quickReplies.scope, "personal"), eq(quickReplies.ownerId, user.id)))!,
  )!;
}

export async function listReplies(user: CurrentUser, opts: { q?: string } = {}): Promise<QuickReply[]> {
  const conds: SQL[] = [visibleCond(user)];
  const q = (opts.q ?? "").trim();
  if (q) conds.push(or(ilike(quickReplies.shortcut, `%${q}%`), ilike(quickReplies.body, `%${q}%`), ilike(quickReplies.title, `%${q}%`))!);
  return db.select().from(quickReplies).where(and(...conds)).orderBy(asc(quickReplies.folder), asc(quickReplies.shortcut));
}

export async function getReply(user: CurrentUser, id: string): Promise<QuickReply | null> {
  const [r] = await db.select().from(quickReplies).where(and(eq(quickReplies.id, id), visibleCond(user))).limit(1);
  return r ?? null;
}

// Colisão de atalho: compartilhadas colidem entre si; pessoais só com as do dono.
export async function shortcutExists(user: CurrentUser, scope: "shared" | "personal", shortcut: string, excludeId?: string): Promise<boolean> {
  const scopeCond =
    scope === "shared"
      ? eq(quickReplies.scope, "shared")
      : and(eq(quickReplies.scope, "personal"), eq(quickReplies.ownerId, user.id))!;
  const conds: SQL[] = [eq(quickReplies.companyId, user.companyId), scopeCond, eq(quickReplies.shortcut, shortcut)];
  if (excludeId) conds.push(sql`${quickReplies.id} <> ${excludeId}`);
  const [row] = await db.select({ id: quickReplies.id }).from(quickReplies).where(and(...conds)).limit(1);
  return !!row;
}

// Helper para a lista agrupada por pasta (usado na tela de configuração).
export function groupByFolder(rows: QuickReply[]): { folder: string; items: QuickReply[] }[] {
  const map = new Map<string, QuickReply[]>();
  for (const r of rows) {
    const f = r.folder?.trim() || "Geral";
    if (!map.has(f)) map.set(f, []);
    map.get(f)!.push(r);
  }
  return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([folder, items]) => ({ folder, items }));
}
