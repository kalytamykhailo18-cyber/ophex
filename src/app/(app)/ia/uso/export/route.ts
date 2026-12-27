import { and, desc, gte } from "drizzle-orm";
import { csvCell } from "@/lib/csv";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { aiUsageEvents } from "@/db/schema";
import { usageChannelLabel, tierLabel, formatBRL } from "@/lib/ai-cost";
import { saoPauloMonthStart } from "@/lib/tz";

// CSV de uso e custo de IA do mês corrente, auditado (spec 11.7). Exportar é
// ação de configuração de IA restrita (ai.view).
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "ai.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "ai.view", detail: "Tentou exportar o uso de IA sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  // Início do mês no fuso de Brasília (não na virada UTC do servidor), para o CSV
  // cobrir exatamente o mesmo recorte que o painel de uso (ia/uso/page.tsx, INC334).
  const periodStart = saoPauloMonthStart();

  const rows = await db
    .select({
      createdAt: aiUsageEvents.createdAt,
      agentName: aiUsageEvents.agentName,
      channel: aiUsageEvents.channel,
      modelTier: aiUsageEvents.modelTier,
      requests: aiUsageEvents.requests,
      costCents: aiUsageEvents.costCents,
    })
    .from(aiUsageEvents)
    .where(and(tenantFilter(user, aiUsageEvents.companyId, aiUsageEvents.clinicId), gte(aiUsageEvents.createdAt, periodStart)))
    .orderBy(desc(aiUsageEvents.createdAt));

  const header = ["Data", "Agente", "Canal", "Nível de modelo", "Requisições", "Custo estimado"];
  const lines = rows.map((r) =>
    [
      new Date(r.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }),
      r.agentName,
      usageChannelLabel[r.channel] ?? r.channel,
      tierLabel(r.modelTier),
      r.requests,
      formatBRL(r.costCents),
    ]
      .map(csvCell)
      .join(";"),
  );

  await logAudit(user, { action: "ai.usage.export", targetType: "report", detail: `Exportou o uso de IA do mês (CSV, ${lines.length} linhas)` });

  const csv = "﻿" + [header.map(csvCell).join(";"), ...lines].join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": 'attachment; filename="uso-ia.csv"' },
  });
}
