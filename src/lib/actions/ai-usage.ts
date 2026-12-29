"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { subscriptions } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { PLANS } from "@/lib/billing";
import { okResult, type FormResult } from "@/lib/form-result";

const AI = "ai.view" as const;

// Ajusta o limiar de alerta de custo (spec 11.7): a partir de que % do limite de
// IA do plano o painel passa a avisar que o consumo está se aproximando do teto.
// Aceita 1..100. Se a empresa ainda não tem assinatura, cria uma em teste do
// plano Profissional (coerente com /assinatura) antes de gravar o limiar.
export async function setAiAlertThreshold(_prev: FormResult, formData: FormData): Promise<FormResult> {
  const user = await requireUser();
  await assertCap(user, AI);

  const raw = Number(formData.get("threshold"));
  const threshold = Math.min(100, Math.max(1, Math.round(Number.isFinite(raw) ? raw : 80)));

  const existing = await db
    .select({ id: subscriptions.id, threshold: subscriptions.aiAlertThreshold })
    .from(subscriptions)
    .where(eq(subscriptions.companyId, user.companyId))
    .limit(1);

  if (existing.length === 0) {
    await db
      .insert(subscriptions)
      .values({
        companyId: user.companyId,
        plan: "profissional",
        status: "trialing",
        priceCents: PLANS.profissional.priceCents,
        aiAlertThreshold: threshold,
      })
      .onConflictDoUpdate({ target: subscriptions.companyId, set: { aiAlertThreshold: threshold } });
  } else {
    if (existing[0].threshold === threshold) {
      revalidatePath("/ia/uso");
      return okResult(`Alerta mantido em ${threshold}% do limite.`);
    }
    await db
      .update(subscriptions)
      .set({ aiAlertThreshold: threshold, updatedAt: new Date() })
      .where(eq(subscriptions.companyId, user.companyId));
  }

  await logAudit(
    { id: user.id, name: user.name, companyId: user.companyId },
    {
      action: "ai.usage.alert_threshold",
      targetType: "subscription",
      targetLabel: "Limiar de alerta de custo de IA",
      detail: `Limiar de alerta ajustado para ${threshold}% do limite de IA do plano`,
    },
  );

  revalidatePath("/ia/uso");
  return okResult(`Alerta ajustado para ${threshold}% do limite de IA.`);
}
