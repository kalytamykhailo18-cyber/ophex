"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, eq, ne, isNull, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { platformPlans } from "@/db/schema";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { logPlatformAudit } from "@/lib/platform/audit";
import { FEATURE_GATES, LIMIT_FIELDS, slugifyPlanKey, clampTrialDays, clampLimit, clampPriceCents } from "@/lib/platform/plans";

async function requirePlanOp(action: string) {
  const op = await requireOperator();
  if (!canOp(op.role, "tenants.plan")) {
    await logPlatformAudit(op, { action: "access.denied", targetType: "capability", targetLabel: "planos", detail: `Tentou ${action} sem permissão.` });
    throw new Error("Acesso negado.");
  }
  return op;
}

export async function createPlan(formData: FormData): Promise<void> {
  const op = await requirePlanOp("criar um plano");
  const name = String(formData.get("name") ?? "").trim();
  const rawKey = String(formData.get("key") ?? "").trim();
  const key = slugifyPlanKey(rawKey || name);
  const priceCents = clampPriceCents(Number(formData.get("priceCents")));
  if (!name || !key) redirect("/operador/planos?err=dados");

  const existing = await db.select({ id: platformPlans.id }).from(platformPlans).where(eq(platformPlans.key, key)).limit(1);
  if (existing[0]) redirect("/operador/planos?err=existe");

  const maxOrder = (await db.select({ s: platformPlans.sortOrder }).from(platformPlans).orderBy(platformPlans.sortOrder)).at(-1)?.s ?? 0;
  await db.insert(platformPlans).values({ key, name, priceCents, sortOrder: maxOrder + 1 });

  await logPlatformAudit(op, { action: "plan.create", targetType: "plan", targetLabel: name, detail: `Criou o plano "${name}" (${key}).` });
  revalidatePath("/operador/planos");
  redirect(`/operador/planos/${key}?saved=criado`);
}

export async function updatePlan(formData: FormData): Promise<void> {
  const op = await requirePlanOp("editar um plano");
  const key = String(formData.get("key") ?? "");
  if (!key) redirect("/operador/planos");
  const cur = (await db.select().from(platformPlans).where(eq(platformPlans.key, key)).limit(1))[0];
  if (!cur) redirect("/operador/planos");

  const name = String(formData.get("name") ?? "").trim() || cur.name;
  const priceCents = clampPriceCents(Number(formData.get("priceCents")));
  const trialDays = clampTrialDays(Number(formData.get("trialDays")));
  const limits: Record<string, number> = {};
  for (const f of LIMIT_FIELDS) limits[f.key] = clampLimit(Number(formData.get(f.key)), f.min);
  const features = FEATURE_GATES.filter((f) => formData.get(`feat_${f.key}`) === "on").map((f) => f.key);

  await db
    .update(platformPlans)
    .set({
      name,
      priceCents,
      trialDays,
      maxUsers: limits.maxUsers,
      maxMessages: limits.maxMessages,
      maxAi: limits.maxAi,
      maxFiles: limits.maxFiles,
      features,
      updatedAt: new Date(),
    })
    .where(eq(platformPlans.key, key));

  await logPlatformAudit(op, { action: "plan.update", targetType: "plan", targetLabel: name, detail: `Editou o plano "${name}" (${key}): preço, limites, recursos e teste.` });
  revalidatePath("/operador/planos");
  revalidatePath(`/operador/planos/${key}`);
  redirect(`/operador/planos/${key}?saved=salvo`);
}

export async function setDefaultPlan(formData: FormData): Promise<void> {
  const op = await requirePlanOp("definir o plano padrão");
  const key = String(formData.get("key") ?? "");
  if (!key) redirect("/operador/planos");
  const cur = (await db.select({ name: platformPlans.name, retiredAt: platformPlans.retiredAt }).from(platformPlans).where(eq(platformPlans.key, key)).limit(1))[0];
  if (!cur) redirect("/operador/planos");
  if (cur.retiredAt) redirect("/operador/planos?err=aposentado");

  // O flip do alvo é gateado em isDefault=false + RETURNING: se o plano já era o
  // padrão, nada muda e não gravamos um "Definiu ... como padrão" falso num
  // duplo-clique. A limpeza dos demais é naturalmente idempotente.
  const flipped = await db.transaction(async (tx) => {
    await tx.update(platformPlans).set({ isDefault: false, updatedAt: new Date() }).where(ne(platformPlans.key, key));
    return tx
      .update(platformPlans)
      .set({ isDefault: true, updatedAt: new Date() })
      .where(and(eq(platformPlans.key, key), eq(platformPlans.isDefault, false)))
      .returning({ id: platformPlans.id });
  });

  if (flipped.length > 0) {
    await logPlatformAudit(op, { action: "plan.set_default", targetType: "plan", targetLabel: cur.name, detail: `Definiu "${cur.name}" como plano padrão (inicial).` });
  }
  revalidatePath("/operador/planos");
  redirect("/operador/planos?saved=padrao");
}

async function setRetired(formData: FormData, retire: boolean): Promise<void> {
  const op = await requirePlanOp(retire ? "aposentar um plano" : "reativar um plano");
  const key = String(formData.get("key") ?? "");
  if (!key) redirect("/operador/planos");
  const cur = (await db.select({ name: platformPlans.name, isDefault: platformPlans.isDefault }).from(platformPlans).where(eq(platformPlans.key, key)).limit(1))[0];
  if (!cur) redirect("/operador/planos");
  // Não dá pra aposentar o plano padrão: novas contas precisam de um padrão.
  if (retire && cur.isDefault) redirect("/operador/planos?err=padraoretira");

  // Compare-and-set no estado observado (aposentar só se ainda ativo; reativar só se
  // aposentado) + RETURNING: sem o gate, um duplo-clique gravava duas vezes
  // "Aposentou"/"Reativou" o plano. Só o vencedor audita.
  const changed = await db
    .update(platformPlans)
    .set({ retiredAt: retire ? new Date() : null, updatedAt: new Date() })
    .where(and(eq(platformPlans.key, key), retire ? isNull(platformPlans.retiredAt) : isNotNull(platformPlans.retiredAt)))
    .returning({ id: platformPlans.id });

  if (changed.length > 0) {
    await logPlatformAudit(op, { action: retire ? "plan.retire" : "plan.restore", targetType: "plan", targetLabel: cur.name, detail: retire ? `Aposentou o plano "${cur.name}". Assinantes atuais permanecem.` : `Reativou o plano "${cur.name}".` });
  }
  revalidatePath("/operador/planos");
  redirect(`/operador/planos?saved=${retire ? "aposentado" : "reativado"}`);
}

export async function retirePlan(formData: FormData): Promise<void> {
  await setRetired(formData, true);
}
export async function restorePlan(formData: FormData): Promise<void> {
  await setRetired(formData, false);
}
