import { and, desc, gte, lt } from "drizzle-orm";
import { csvCell } from "@/lib/csv";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { tenantFilter } from "@/lib/guard";
import { db } from "@/db";
import { aiConversations } from "@/db/schema";
import { outcomeLabel, usageChannelLabel, isConvPeriod, convPeriodRange, CONV_PERIOD_LABEL } from "@/lib/ai-conversations";

// CSV de conversas de IA do mês corrente, auditado (spec 11.5). Exportar é ação
// de configuração de IA restrita (ai.view). Não inclui o transcrito completo
// (dado potencialmente sensível) — só o resumo monitorável de cada conversa.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return new Response("Não autenticado.", { status: 401 });
  if (!hasCap(user.capabilities, "ai.view")) {
    await logAudit(user, { action: "access.denied", targetType: "capability", targetLabel: "ai.view", detail: "Tentou exportar conversas de IA sem permissão." });
    return new Response("Acesso negado.", { status: 403 });
  }

  // Mesmo recorte de período que a tela (?period=month|prev|7d), para o CSV sair
  // do que o usuário está vendo, não sempre do mês corrente.
  const periodP = new URL(req.url).searchParams.get("period");
  const period = isConvPeriod(periodP) ? periodP : "month";
  const { start: periodStart, end: periodEnd } = convPeriodRange(period);

  const rows = await db
    .select({
      startedAt: aiConversations.startedAt,
      contactName: aiConversations.contactName,
      agentName: aiConversations.agentName,
      channel: aiConversations.channel,
      outcome: aiConversations.outcome,
      messageCount: aiConversations.messageCount,
      handoffReason: aiConversations.handoffReason,
      unansweredQuestion: aiConversations.unansweredQuestion,
      flagged: aiConversations.flagged,
    })
    .from(aiConversations)
    .where(
      and(
        tenantFilter(user, aiConversations.companyId, aiConversations.clinicId),
        gte(aiConversations.startedAt, periodStart),
        periodEnd ? lt(aiConversations.startedAt, periodEnd) : undefined,
      ),
    )
    .orderBy(desc(aiConversations.startedAt));

  const header = ["Data", "Contato", "Agente", "Canal", "Desfecho", "Mensagens", "Motivo do handoff", "Pergunta sem resposta", "Sinalizada"];
  const lines = rows.map((r) =>
    [
      // startedAt é um instante REAL: renderiza no fuso da clínica (Brasília),
      // não no do servidor (UTC), senão sai ~3h adiantado no CSV.
      new Date(r.startedAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }),
      r.contactName,
      r.agentName,
      usageChannelLabel[r.channel] ?? r.channel,
      outcomeLabel[r.outcome] ?? r.outcome,
      r.messageCount,
      r.handoffReason ?? "",
      r.unansweredQuestion ?? "",
      r.flagged ? "sim" : "não",
    ]
      .map(csvCell)
      .join(";"),
  );

  await logAudit(user, { action: "ai.conversation.export", targetType: "report", detail: `Exportou as conversas de IA (${CONV_PERIOD_LABEL[period]}, CSV, ${lines.length} linhas)` });

  const csv = "﻿" + [header.map(csvCell).join(";"), ...lines].join("\r\n");
  return new Response(csv, {
    status: 200,
    headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="conversas-ia-${period}.csv"` },
  });
}
