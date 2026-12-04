"use server";

import { z } from "zod";
import { and, eq, not } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { automations, automationTriggerEnum } from "@/db/schema";
import { requireUser } from "@/lib/guard";

const schema = z.object({
  name: z.string().min(2, "Dê um nome à automação."),
  trigger: z.enum(automationTriggerEnum.enumValues),
  delayHours: z.string().optional(),
  message: z.string().optional(),
});

export type AutomationState = { error?: string; ok?: boolean } | undefined;

export async function createAutomation(
  _prev: AutomationState,
  formData: FormData,
): Promise<AutomationState> {
  const user = await requireUser();
  if (user.role !== "owner" && user.role !== "admin") {
    return { error: "Sem permissão para criar automações." };
  }
  const parsed = schema.safeParse({
    name: formData.get("name"),
    trigger: formData.get("trigger"),
    delayHours: formData.get("delayHours") || undefined,
    message: formData.get("message") || undefined,
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Dados inválidos." };

  const delay = parsed.data.delayHours ? parseInt(parsed.data.delayHours, 10) : null;

  await db.insert(automations).values({
    companyId: user.companyId,
    name: parsed.data.name.trim(),
    trigger: parsed.data.trigger,
    delayHours: Number.isFinite(delay as number) ? delay : null,
    message: parsed.data.message?.trim() || null,
    active: true,
  });

  revalidatePath("/automacoes");
  return { ok: true };
}

export async function toggleAutomation(formData: FormData): Promise<void> {
  const user = await requireUser();
  if (user.role !== "owner" && user.role !== "admin") return;
  const id = String(formData.get("id") ?? "");
  if (!id) return;
  await db
    .update(automations)
    .set({ active: not(automations.active) })
    .where(and(eq(automations.id, id), eq(automations.companyId, user.companyId)));
  revalidatePath("/automacoes");
}
