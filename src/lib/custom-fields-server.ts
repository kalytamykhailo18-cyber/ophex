// §14.4 Campos personalizados (servidor, NÃO "use server"): carrega as definições
// da empresa para a tela de configuração e para o contato 360.
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { customFields } from "@/db/schema";
import type { CustomField } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

export async function listFieldDefs(
  user: CurrentUser,
  opts: { activeOnly?: boolean; for360?: boolean; entity?: string } = {},
): Promise<CustomField[]> {
  const conds = [eq(customFields.companyId, user.companyId), eq(customFields.entity, opts.entity ?? "contact")];
  if (opts.activeOnly) conds.push(isNull(customFields.archivedAt));
  if (opts.for360) conds.push(eq(customFields.showOn360, true));
  return db.select().from(customFields).where(and(...conds)).orderBy(asc(customFields.sortOrder), asc(customFields.createdAt));
}

export async function getFieldDef(user: CurrentUser, id: string): Promise<CustomField | null> {
  const [f] = await db.select().from(customFields).where(and(eq(customFields.id, id), eq(customFields.companyId, user.companyId))).limit(1);
  return f ?? null;
}
