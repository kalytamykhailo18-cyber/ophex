import "server-only";
import { and, count, eq, gte, isNull, ne } from "drizzle-orm";
import { db } from "@/db";
import { users, waMessages, encounterAiDrafts, documents } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";
import type { MeterKey } from "@/lib/billing";

// Uso corrente da empresa para os medidores da assinatura (spec 9.3). Mensagens
// e IA são do mês corrente; usuários e arquivos são o total vigente.
export async function getUsage(user: CurrentUser): Promise<Record<MeterKey, number>> {
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const [u, m, a, f] = await Promise.all([
    db.select({ n: count() }).from(users).where(and(eq(users.companyId, user.companyId), eq(users.active, true))),
    db.select({ n: count() }).from(waMessages).where(and(eq(waMessages.companyId, user.companyId), gte(waMessages.createdAt, monthStart))),
    db.select({ n: count() }).from(encounterAiDrafts).where(and(eq(encounterAiDrafts.companyId, user.companyId), ne(encounterAiDrafts.status, "empty"), gte(encounterAiDrafts.createdAt, monthStart))),
    db.select({ n: count() }).from(documents).where(and(eq(documents.companyId, user.companyId), isNull(documents.deletedAt))),
  ]);

  return {
    users: Number(u[0]?.n ?? 0),
    messages: Number(m[0]?.n ?? 0),
    ai: Number(a[0]?.n ?? 0),
    files: Number(f[0]?.n ?? 0),
  };
}
