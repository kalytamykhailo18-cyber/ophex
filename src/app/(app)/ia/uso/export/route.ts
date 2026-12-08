import { and, desc, gte } from "drizzle-orm";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { aiUsageEvents } from "@/db/schema";
import { usageChannelLabel, tierLabel, formatBRL } from "@/lib/ai-cost";

// CSV de uso e custo de IA do mês corrente, auditado (spec 11.7). Exportar é
// ação de configuração de IA restrita (ai.view).
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "ai.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "ai.view", detail: "Tentou exportar o uso de IA sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  const now = new Date();
  const periodStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);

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

  const csvCell = (v: string | number | null | undefined) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["Data", "Agente", "Canal", "Nível de modelo", "Requisições", "Custo estimado"];
  const lines = rows.map((r) =>
    [
      new Date(r.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }),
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
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="uso-ia.csv"' },
  });
}
