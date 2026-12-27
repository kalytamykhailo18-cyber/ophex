// §14.4 Campos personalizados (servidor, NÃO "use server"): carrega as definições
// da empresa para a tela de configuração e para o contato 360.
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { customFields, patients, appointments } from "@/db/schema";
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

// Quantos registros (contatos ou agendamentos) já têm valor guardado para este
// campo, e quantos por valor. Usado para impedir que uma edição (mudar o tipo,
// remover/renomear uma opção de Lista) apague dados existentes em silêncio.
export async function fieldValueUsage(
  user: CurrentUser,
  field: Pick<CustomField, "key" | "entity">,
): Promise<{ total: number; byValue: Map<string, number> }> {
  const col = field.entity === "appointment" ? appointments.customValues : patients.customValues;
  const table = field.entity === "appointment" ? appointments : patients;
  const companyCol = field.entity === "appointment" ? appointments.companyId : patients.companyId;
  const rows = await db
    .select({ v: sql<string | null>`${col} ->> ${field.key}`, n: sql<number>`count(*)::int` })
    .from(table)
    .where(and(eq(companyCol, user.companyId), sql`jsonb_exists(${col}, ${field.key})`))
    .groupBy(sql`1`);
  const byValue = new Map<string, number>();
  let total = 0;
  for (const r of rows) {
    const v = (r.v ?? "").trim();
    if (v === "") continue; // chave presente mas vazia não conta como dado
    byValue.set(v, (byValue.get(v) ?? 0) + r.n);
    total += r.n;
  }
  return { total, byValue };
}
