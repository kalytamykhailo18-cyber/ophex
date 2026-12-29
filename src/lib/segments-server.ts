// Fase 5 §5.1 — Avaliação ao vivo de um público contra o banco. Traduz a
// definição (lib/segments) numa consulta sobre pacientes, sempre no escopo do
// inquilino, e sempre excluindo registros arquivados ou anonimizados (LGPD).
import "server-only";
import { and, eq, inArray, notInArray, isNotNull, isNull, ne, gte, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { patients, patientTags, appointments } from "@/db/schema";
import { sanitizeDef, isEmptyDef, SEGMENT_MAX } from "@/lib/segments";
import { likeContains } from "@/lib/sql-like";
import { saoPauloWallNow } from "@/lib/tz";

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

  if (def.birthday) {
    // "Hoje" no fuso da clínica (mesmo critério do gatilho de aniversário das
    // automações), para que campanha e automação concordem sobre quem conta.
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const [, month, day] = parts.split("-").map((s) => parseInt(s, 10));
    conds.push(isNotNull(patients.birthDate));
    conds.push(sql`extract(month from ${patients.birthDate}) = ${month}`);
    if (def.birthday === "today") conds.push(sql`extract(day from ${patients.birthDate}) = ${day}`);
  }

  if (def.customField?.key) {
    const path = sql`${patients.customValues} ->> ${def.customField.key}`;
    const v = def.customField.value;
    if (def.customField.op === "is") conds.push(sql`${path} = ${v}`);
    else if (def.customField.op === "is_not") conds.push(sql`coalesce(${path}, '') <> ${v}`);
    // "contém": escapa os curingas de LIKE (% _ \) para casar o valor LITERALMENTE.
    // Sem isto, um valor com código (ex.: "AB_12") trataria o _ como curinga e
    // casaria "AB912" etc., incluindo contatos errados no público da campanha.
    else conds.push(sql`${path} ilike ${likeContains(v)}`);
  }

  if (def.tagIds?.length) {
    const tagged = db.select({ pid: patientTags.patientId }).from(patientTags).where(inArray(patientTags.tagId, def.tagIds));
    conds.push(inArray(patients.id, tagged));
  }

  if (def.lastVisit) {
    // appointments.startsAt é flutuante (hora de parede de SP gravada como se
    // UTC), então o corte "N dias atrás" precisa estar no mesmo referencial de
    // parede — senão o limite erra 3h e um paciente cuja última consulta caia
    // nessa faixa fica mal classificado (fora de um público "visitou nos últimos
    // N dias" ou dentro de um público de reativação "não visitou", gerando
    // disparo errado). Usa o "agora" de parede de SP como base da subtração.
    const cutoff = new Date(saoPauloWallNow().getTime() - def.lastVisit.days * 86400000);
    // Escopo por empresa na subconsulta de consultas: um público é sempre de UMA
    // empresa, mas sem o filtro a subconsulta varria as consultas de TODOS os
    // inquilinos (num SaaS multiempresa, o público de reativação de uma clínica lia
    // a agenda das outras). É result-neutral (patient_id é único global e
    // appointments.company_id = o da própria ficha — invariante verificada), mas
    // escopa a varredura e mantém a defesa em profundidade do resto do arquivo. O
    // ramo "não visitou" usa notInArray (mesmo builder do "visitou", simétrico) em
    // vez de um `not in` cru à mão — remove o footgun de NULL do NOT IN e a assimetria.
    const seenRecently = db
      .select({ pid: appointments.patientId })
      .from(appointments)
      .where(and(eq(appointments.companyId, scope.companyId), eq(appointments.status, "done"), gte(appointments.startsAt, cutoff)));
    if (def.lastVisit.op === "within") conds.push(inArray(patients.id, seenRecently));
    else conds.push(notInArray(patients.id, seenRecently));
  }

  const rows = await db
    .select({ id: patients.id, name: patients.name, phone: patients.phone, email: patients.email })
    .from(patients)
    .where(and(...conds))
    .orderBy(patients.name)
    .limit(opts.limit ?? SEGMENT_MAX);

  return { rows, count: rows.length, empty: false };
}
