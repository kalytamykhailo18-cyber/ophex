// Helper de servidor (NÃO é "use server"/server action): garante que a empresa
// tenha as regras de lembrete padrão (uma por tipo), criando as que faltarem.
// Idempotente; chamado pela página de configuração de lembretes.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { reminderRules } from "@/db/schema";
import { REMINDER_TYPES } from "@/lib/reminders";
import type { CurrentUser } from "@/lib/auth";

export async function ensureDefaultReminders(user: CurrentUser): Promise<void> {
  const existing = await db
    .select({ type: reminderRules.type })
    .from(reminderRules)
    .where(and(eq(reminderRules.companyId, user.companyId), eq(reminderRules.isDefault, true)));
  const have = new Set(existing.map((r) => r.type));
  const missing = REMINDER_TYPES.filter((t) => !have.has(t.key));
  if (missing.length === 0) return;
  await db.insert(reminderRules).values(
    missing.map((t) => ({
      companyId: user.companyId,
      type: t.key,
      isDefault: true,
      enabled: true,
      offsetsHours: t.defaultOffsets,
      channel: "whatsapp" as const,
      template: t.defaultTemplate,
      serviceScope: [],
      oneTapConfirm: t.key === "appointment",
      createdBy: user.id,
    })),
  );
}
