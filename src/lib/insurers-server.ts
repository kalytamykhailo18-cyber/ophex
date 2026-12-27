import "server-only";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { insurers, insurancePlans, patients } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";

// Fase 7 §2: operadoras e planos da empresa, para a configuração de convênios e
// para escolher o convênio do paciente / da consulta.

export async function listInsurers(user: CurrentUser, opts: { activeOnly?: boolean } = {}) {
  const conds = [eq(insurers.companyId, user.companyId)];
  if (opts.activeOnly) conds.push(eq(insurers.active, true));
  return db.select().from(insurers).where(and(...conds)).orderBy(asc(insurers.name));
}

export async function listPlans(user: CurrentUser, opts: { insurerId?: string; activeOnly?: boolean } = {}) {
  const conds = [eq(insurancePlans.companyId, user.companyId)];
  if (opts.insurerId) conds.push(eq(insurancePlans.insurerId, opts.insurerId));
  if (opts.activeOnly) {
    // "Ativo para seleção" = o plano está ativo E a operadora NÃO foi arquivada.
    // Sem a segunda condição, arquivar uma operadora deixaria seus planos ainda
    // ativos vazarem para novos cadastros/guias (com o nome da operadora em
    // branco e selecionáveis), contrariando "arquivar esconde de novos cadastros".
    conds.push(eq(insurancePlans.active, true));
    conds.push(sql`exists (select 1 from ${insurers} where ${insurers.id} = ${insurancePlans.insurerId} and ${insurers.active} = true)`);
  }
  return db.select().from(insurancePlans).where(and(...conds)).orderBy(asc(insurancePlans.name));
}

// Quantos pacientes estão vinculados a cada operadora, para que arquivar uma
// operadora em uso não aconteça às cegas. Mapa insurerId -> nº de pacientes.
export async function insurerPatientCounts(user: CurrentUser): Promise<Map<string, number>> {
  const rows = await db
    .select({ insurerId: patients.insurerId, n: sql<number>`count(*)::int` })
    .from(patients)
    .where(and(eq(patients.companyId, user.companyId), isNotNull(patients.insurerId)))
    .groupBy(patients.insurerId);
  const m = new Map<string, number>();
  for (const r of rows) if (r.insurerId) m.set(r.insurerId, r.n);
  return m;
}

// Quantos pacientes estão vinculados a cada PLANO (para avisar antes de arquivar
// um plano que ainda está em uso, como já se faz com a operadora).
export async function planPatientCounts(user: CurrentUser): Promise<Map<string, number>> {
  const rows = await db
    .select({ planId: patients.insurancePlanId, n: sql<number>`count(*)::int` })
    .from(patients)
    .where(and(eq(patients.companyId, user.companyId), isNotNull(patients.insurancePlanId)))
    .groupBy(patients.insurancePlanId);
  const m = new Map<string, number>();
  for (const r of rows) if (r.planId) m.set(r.planId, r.n);
  return m;
}
