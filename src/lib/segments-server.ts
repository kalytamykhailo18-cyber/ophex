// Fase 5 §5.1 — Avaliação ao vivo de um público contra o banco. Traduz a
// definição (lib/segments) numa consulta sobre pacientes, sempre no escopo do
// inquilino, e sempre excluindo registros arquivados ou anonimizados (LGPD).
import "server-only";
import { and, eq, inArray, isNotNull, isNull, ne, gte, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { patients, patientTags, appointments } from "@/db/schema";
import { sanitizeDef, isEmptyDef } from "@/lib/segments";

export type SegmentRow = { id: string; name: string; phone: string | null; email: string | null };
export type SegmentScope = { companyId: string; clinicId?: string | null };

export async function evaluateSegment(
  scope: SegmentScope,
  rawDef: unknown,
  opts: { limit?: number } = {},
): Promise<{ rows: SegmentRow[]; count: number; empty: boolean }> {
  const def = sanitizeDef(rawDef);
  // Público sem nenhum critério não é avaliado — não se dispara para a base toda
  // por engano. A UI impede salvar/enviar nesse estado.
  if (isEmptyDef(def)) return { rows: [], count: 0, empty: true };

  const conds: SQL[] = [
    eq(patients.companyId, scope.companyId),
    isNull(patients.archivedAt),
    eq(patients.lgpdStatus, "active"),
  ];
  if (scope.clinicId) conds.push(eq(patients.clinicId, scope.clinicId));

  if (def.stages?.length) conds.push(inArray(patients.stage, def.stages));
  if (def.sources?.length) conds.push(inArray(patients.source, def.sources));
  if (def.consent?.length) conds.push(inArray(patients.consentStatus, def.consent));
  if (def.payerType?.length) conds.push(inArray(patients.payerType, def.payerType));
  if (def.requireChannel === "whatsapp") conds.push(and(isNotNull(patients.phone), ne(patients.phone, ""))!);
  if (def.requireChannel === "email") conds.push(and(isNotNull(patients.email), ne(patients.email, ""))!);

  if (def.customField?.key) {
    const path = sql`${patients.customValues} ->> ${def.customField.key}`;
    const v = def.customField.value;
    if (def.customField.op === "is") conds.push(sql`${path} = ${v}`);
    else if (def.customField.op === "is_not") conds.push(sql`coalesce(${path}, '') <> ${v}`);
    else conds.push(sql`${path} ilike ${"%" + v + "%"}`);
  }

  if (def.tagIds?.length) {
    const tagged = db.select({ pid: patientTags.patientId }).from(patientTags).where(inArray(patientTags.tagId, def.tagIds));
    conds.push(inArray(patients.id, tagged));
  }

  if (def.lastVisit) {
    const cutoff = new Date(Date.now() - def.lastVisit.days * 86400000);
    const seenRecently = db
      .select({ pid: appointments.patientId })
      .from(appointments)
      .where(and(eq(appointments.status, "done"), gte(appointments.startsAt, cutoff)));
    if (def.lastVisit.op === "within") conds.push(inArray(patients.id, seenRecently));
    else conds.push(sql`${patients.id} not in (select ${appointments.patientId} from ${appointments} where ${appointments.status} = 'done' and ${appointments.startsAt} >= ${cutoff})`);
  }

  const rows = await db
    .select({ id: patients.id, name: patients.name, phone: patients.phone, email: patients.email })
    .from(patients)
    .where(and(...conds))
    .orderBy(patients.name)
    .limit(opts.limit ?? 5000);

  return { rows, count: rows.length, empty: false };
}
