import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { insurers, insurancePlans } from "@/db/schema";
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
  if (opts.activeOnly) conds.push(eq(insurancePlans.active, true));
  return db.select().from(insurancePlans).where(and(...conds)).orderBy(asc(insurancePlans.name));
}
