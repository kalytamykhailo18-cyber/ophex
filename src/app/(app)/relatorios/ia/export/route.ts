import { and, eq, gte, lte } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { aiConversations, aiUsageEvents } from "@/db/schema";
import { rangeToDates, rangeLabel, isRange } from "@/lib/reports";
import { outcomeCounts, handoffRate, outcomeLabel, type ConvRow } from "@/lib/ai-conversations";
import { formatBRL } from "@/lib/ai-cost";
import type { AiUsageChannel } from "@/db/schema";

// CSV de desempenho da IA (spec 13.5/13.0): auditado, honrando período, canal,
// agente e clínica. Restrito a ai.view. Sem conteúdo clínico (só agregados).
const CHANNELS: AiUsageChannel[] = ["whatsapp", "instagram", "email"];

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "ai.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "ai.view", detail: "Tentou exportar o relatório de IA sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const url = new URL(req.url);
  const rangeP = url.searchParams.get("range") ?? undefined;
  const clinicP = url.searchParams.get("clinic") ?? undefined;
  const channelP = url.searchParams.get("channel") ?? undefined;
  const agentF = url.searchParams.get("agent") || null;
  const range = isRange(rangeP) ? rangeP! : "30d";
  const { start, end } = rangeToDates(range);
  const channelF = CHANNELS.includes(channelP as AiUsageChannel) ? (channelP as AiUsageChannel) : null;

  const clinicFilter = user.clinicId ? null : clinicP || null;
  const convConds = [tenantFilter(user, aiConversations.companyId, aiConversations.clinicId)];
  const usageConds = [tenantFilter(user, aiUsageEvents.companyId, aiUsageEvents.clinicId)];
  if (clinicFilter) { convConds.push(eq(aiConversations.clinicId, clinicFilter)); usageConds.push(eq(aiUsageEvents.clinicId, clinicFilter)); }
  if (channelF) { convConds.push(eq(aiConversations.channel, channelF)); usageConds.push(eq(aiUsageEvents.channel, channelF)); }
  if (start) { convConds.push(gte(aiConversations.startedAt, start)); usageConds.push(gte(aiUsageEvents.createdAt, start)); }
  convConds.push(lte(aiConversations.startedAt, end));
  usageConds.push(lte(aiUsageEvents.createdAt, end));

  let rows = (await db
    .select({ id: aiConversations.id, outcome: aiConversations.outcome, channel: aiConversations.channel, agentName: aiConversations.agentName, handoffReason: aiConversations.handoffReason, unansweredQuestion: aiConversations.unansweredQuestion, flagged: aiConversations.flagged, resolvedToKnowledge: aiConversations.resolvedToKnowledge })
    .from(aiConversations)
    .where(and(...convConds))) as ConvRow[];
  let usage = await db.select({ agentName: aiUsageEvents.agentName, costCents: aiUsageEvents.costCents }).from(aiUsageEvents).where(and(...usageConds));
  if (agentF) { rows = rows.filter((r) => r.agentName === agentF); usage = usage.filter((u) => u.agentName === agentF); }

  const total = rows.length;
  const booked = rows.filter((r) => r.outcome === "booked").length;
  const costTotal = usage.reduce((s, u) => s + u.costCents, 0);
  const counts = outcomeCounts(rows);

  const csvCell = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  const lines: string[] = [["Seção", "Item", "Valor"].map(csvCell).join(";")];
  lines.push(["Período", rangeLabel(range), ""].map(csvCell).join(";"));
  lines.push(["Resumo", "Conversas de IA", total].map(csvCell).join(";"));
  lines.push(["Resumo", "Taxa de repasse a humano (%)", handoffRate(rows)].map(csvCell).join(";"));
  lines.push(["Resumo", "Custo total", formatBRL(costTotal)].map(csvCell).join(";"));
  lines.push(["Resumo", "Custo por agendamento", booked > 0 ? formatBRL(Math.round(costTotal / booked)) : "—"].map(csvCell).join(";"));
  counts.forEach((c) => lines.push(["Desfecho", outcomeLabel[c.outcome], c.count].map(csvCell).join(";")));

  await logAudit(user, { action: "report.export", targetType: "report", targetLabel: "ia-desempenho", detail: `Exportou o desempenho da IA (CSV, ${rangeLabel(range)})` });

  const csv = "﻿" + lines.join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="desempenho-ia.csv"' },
  });
}
