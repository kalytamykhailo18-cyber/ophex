// Helper de servidor (NÃO é "use server"/server action): garante que a empresa
// tenha as regras de lembrete padrão (uma por tipo), criando as que faltarem.
// Idempotente; chamado pela página de configuração de lembretes.
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { reminderRules, automationJobs } from "@/db/schema";
import { REMINDER_TYPES } from "@/lib/reminders";
import { withContactLock } from "@/lib/inbox/contact-lock";
import type { CurrentUser } from "@/lib/auth";

// Remove os lembretes de consulta AINDA PENDENTES de um agendamento. Chamado por
// todo caminho que REMARCA a consulta (interno, online, assistente de IA): o job
// pendente foi agendado para (horário ANTIGO - offset) e, se não for apagado,
// DISPARA no horário antigo — o paciente receberia um lembrete para um horário que
// já não existe. O enfileirador (engine.ts) já recria o lembrete do horário novo
// por conta própria: o dedupeKey inclui o epoch do startsAt, então o novo horário
// gera naturalmente um job com chave diferente na próxima varredura (não há conflito
// a destravar aqui). Apagar só os 'pending' evita o disparo no horário errado; os
// já enviados ('done') permanecem, então não há reenvio. Best-effort, idempotente.
// Mantém o comportamento num único lugar para todos os caminhos de remarcação.
export async function clearPendingAppointmentReminders(companyId: string, appointmentId: string): Promise<void> {
  await db
    .delete(automationJobs)
    .where(
      and(
        eq(automationJobs.companyId, companyId),
        eq(automationJobs.kind, "reminder.appointment"),
        eq(automationJobs.refId, appointmentId),
        eq(automationJobs.status, "pending"),
      ),
    );
}

export async function ensureDefaultReminders(user: CurrentUser): Promise<void> {
  // Leitura rápida fora da trava: no caso comum (defaults já existem) evita o
  // custo da transação+lock a cada carregamento da página de configuração.
  const existing = await db
    .select({ type: reminderRules.type })
    .from(reminderRules)
    .where(and(eq(reminderRules.companyId, user.companyId), eq(reminderRules.isDefault, true)));
  const have = new Set(existing.map((r) => r.type));
  if (REMINDER_TYPES.every((t) => have.has(t.key))) return;

  // Recheck+insert sob o advisory lock por empresa: o índice (company_id, type) é
  // NÃO-único, então duas cargas simultâneas desta página num tenant novo passavam
  // ambas pelo "falta o default" e inseriam DUAS regras default por tipo. O motor
  // enfileira um lembrete por regra habilitada, logo o default duplicado vira
  // lembrete DUPLICADO para o paciente — exatamente o cenário de falha
  // "notificações duplicadas" do cliente. A segunda chamada espera a primeira
  // comitar e o re-check DENTRO da transação já enxerga os defaults recém-criados,
  // inserindo só o que ainda falta (nada, no caso concorrente).
  await withContactLock(user.companyId, "reminder-defaults", async (tx) => {
    const current = await tx
      .select({ type: reminderRules.type })
      .from(reminderRules)
      .where(and(eq(reminderRules.companyId, user.companyId), eq(reminderRules.isDefault, true)));
    const haveNow = new Set(current.map((r) => r.type));
    const missing = REMINDER_TYPES.filter((t) => !haveNow.has(t.key));
    if (missing.length === 0) return;
    await tx.insert(reminderRules).values(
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
  });
}
