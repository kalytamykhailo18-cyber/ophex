import "server-only";
import { and, count, eq, gte, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { users, waMessages, aiUsageEvents, documents } from "@/db/schema";
import type { CurrentUser } from "@/lib/auth";
import type { MeterKey } from "@/lib/billing";
import { saoPauloMonthStart } from "@/lib/tz";

// Uso corrente da empresa para os medidores da assinatura (spec 9.3). Mensagens
// e IA são do mês corrente; usuários e arquivos são o total vigente. O mês é o do
// fuso da clínica (Brasília), não o do servidor (UTC) — senão perto da virada o
// medidor contava ~3h no mês errado, divergindo do painel financeiro/dashboard.
// O medidor de mensagens conta apenas ENVIOS (direction="out"): a regra do teto
// (METER_AT_LIMIT.messages) é "envios adicionais ficam bloqueados no mês; o
// recebimento continua", então incluir as mensagens recebidas ("in") inflava o uso
// e podia alarmar o inquilino ou bloquear indevidamente um downgrade.
// O medidor de IA usa a MESMA métrica que o runtime enforça e que o painel /ia/uso
// exibe: soma de aiUsageEvents.requests no mês (ai/runtime.ts linhas 145-150). Antes
// contava encounterAiDrafts (só rascunhos de evolução clínica, uma fatia estreita),
// um número que não batia com o que é bloqueado nem com o painel de uso — e podia
// liberar/bloquear um downgrade pela métrica errada.
export async function getUsage(user: CurrentUser): Promise<Record<MeterKey, number>> {
  const monthStart = saoPauloMonthStart();

  const [u, m, a, f] = await Promise.all([
    db.select({ n: count() }).from(users).where(and(eq(users.companyId, user.companyId), eq(users.active, true))),
    db.select({ n: count() }).from(waMessages).where(and(eq(waMessages.companyId, user.companyId), eq(waMessages.direction, "out"), gte(waMessages.createdAt, monthStart))),
    db.select({ n: sql<number>`coalesce(sum(${aiUsageEvents.requests}),0)::int` }).from(aiUsageEvents).where(and(eq(aiUsageEvents.companyId, user.companyId), gte(aiUsageEvents.createdAt, monthStart))),
    db.select({ n: count() }).from(documents).where(and(eq(documents.companyId, user.companyId), isNull(documents.deletedAt))),
  ]);

  return {
    users: Number(u[0]?.n ?? 0),
    messages: Number(m[0]?.n ?? 0),
    ai: Number(a[0]?.n ?? 0),
    files: Number(f[0]?.n ?? 0),
  };
}
