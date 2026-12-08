"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { reminderRules } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { logAudit } from "@/lib/audit";
import { typeByKey, parseOffsets, isReminderType, isChannel, reminderTypeLabel } from "@/lib/reminders";
import type { CurrentUser } from "@/lib/auth";

const CAP = "automations.view" as const;

function audit(user: CurrentUser) {
  return { id: user.id, name: user.name, companyId: user.companyId };
}

async function loadRule(user: CurrentUser, id: string) {
  if (!id) return null;
  const [row] = await db
    .select()
    .from(reminderRules)
    .where(and(eq(reminderRules.id, id), eq(reminderRules.companyId, user.companyId)))
    .limit(1);
  return row ?? null;
}

export async function toggleReminderType(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadRule(user, id);
  if (!row) return;
  await db.update(reminderRules).set({ enabled: !row.enabled, updatedAt: new Date() }).where(eq(reminderRules.id, id));
  await logAudit(audit(user), { action: "reminder.toggle", targetType: "reminder_rule", targetId: id, targetLabel: reminderTypeLabel(row.type), detail: `${row.enabled ? "Desativou" : "Ativou"} o lembrete de ${reminderTypeLabel(row.type).toLowerCase()}` });
  revalidatePath("/automacoes/lembretes");
}

export async function saveReminderRule(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadRule(user, id);
  if (!row) return;
  const offsets = parseOffsets(row.type, String(formData.get("offsets") ?? ""));
  const channelRaw = String(formData.get("channel") ?? "");
  const channel = isChannel(channelRaw) ? channelRaw : row.channel;
  const template = String(formData.get("template") ?? "").trim() || row.template;
  const oneTapConfirm = row.type === "appointment" ? formData.get("oneTapConfirm") === "on" : row.oneTapConfirm;
  await db
    .update(reminderRules)
    .set({ offsetsHours: offsets.length ? offsets : row.offsetsHours, channel, template, oneTapConfirm, updatedAt: new Date() })
    .where(eq(reminderRules.id, id));
  await logAudit(audit(user), { action: "reminder.save", targetType: "reminder_rule", targetId: id, targetLabel: reminderTypeLabel(row.type), detail: `Ajustou o lembrete de ${reminderTypeLabel(row.type).toLowerCase()} (horário/canal/modelo)` });
  revalidatePath("/automacoes/lembretes");
}

export async function setReminderScope(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadRule(user, id);
  if (!row) return;
  const services = formData.getAll("service").map(String).filter(Boolean);
  await db.update(reminderRules).set({ serviceScope: services, updatedAt: new Date() }).where(eq(reminderRules.id, id));
  await logAudit(audit(user), { action: "reminder.scope", targetType: "reminder_rule", targetId: id, targetLabel: reminderTypeLabel(row.type), detail: `Ajustou o escopo de serviços do lembrete de ${reminderTypeLabel(row.type).toLowerCase()}` });
  revalidatePath("/automacoes/lembretes");
}

// Cria um override por serviço para um tipo (regra não-padrão com escopo).
export async function addReminderOverride(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const typeRaw = String(formData.get("type") ?? "");
  if (!isReminderType(typeRaw)) return;
  const services = formData.getAll("service").map(String).filter(Boolean);
  if (services.length === 0) return;
  const meta = typeByKey[typeRaw];
  await db.insert(reminderRules).values({
    companyId: user.companyId,
    type: typeRaw,
    isDefault: false,
    enabled: true,
    offsetsHours: meta.defaultOffsets,
    channel: "whatsapp",
    template: meta.defaultTemplate,
    serviceScope: services,
    oneTapConfirm: typeRaw === "appointment",
    createdBy: user.id,
  });
  await logAudit(audit(user), { action: "reminder.override", targetType: "reminder_rule", targetLabel: reminderTypeLabel(typeRaw), detail: `Criou um ajuste por serviço do lembrete de ${reminderTypeLabel(typeRaw).toLowerCase()}` });
  revalidatePath("/automacoes/lembretes");
}

export async function deleteReminderOverride(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "");
  const row = await loadRule(user, id);
  if (!row || row.isDefault) return; // nunca apaga a regra padrão
  await db.delete(reminderRules).where(and(eq(reminderRules.id, id), eq(reminderRules.companyId, user.companyId)));
  await logAudit(audit(user), { action: "reminder.override_delete", targetType: "reminder_rule", targetId: id, targetLabel: reminderTypeLabel(row.type), detail: `Removeu um ajuste por serviço do lembrete de ${reminderTypeLabel(row.type).toLowerCase()}` });
  revalidatePath("/automacoes/lembretes");
}
