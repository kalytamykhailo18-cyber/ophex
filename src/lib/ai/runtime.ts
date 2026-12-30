import "server-only";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  aiChannelAssignments,
  aiAgents,
  aiAgentVersions,
  aiUsageEvents,
  aiResponseCache,
  aiRoutingSettings,
  aiConversations,
  aiConversationTurns,
  services,
  subscriptions,
  waConversations,
  waConversationNotes,
  waMessages,
  type AiModelTier,
  type ConvTurnAnnotation,
} from "@/db/schema";
import { toolByKey } from "@/lib/ai-agents";
import { providerSend } from "@/lib/whatsapp/provider";
import { isWithinBusinessHours } from "@/lib/business-hours";
import { logAudit } from "@/lib/audit";
import { planAgentTurn, type PlanConfig } from "@/lib/ai/agent-plan";
import { resolveNlu } from "@/lib/ai/nlu-provider";
import { interpretDeterministic } from "@/lib/ai/understanding";
import { generateAgentReply, type GenReplyTurn } from "@/lib/ai/reply-generator";
import { aiConfigured } from "@/lib/ai";
import { asDepth } from "@/lib/retrieval";
import { pickModelForTier } from "@/lib/ai/model-router";
import { executeAgentTool, type ToolContext } from "@/lib/ai/tools";
import { PLANS, type PlanId } from "@/lib/billing";
import { saoPauloMonthStart } from "@/lib/tz";
import type { WebhookChannel } from "@/lib/whatsapp/inbound";

// Chave de cache de uma pergunta: minúsculas, sem acento e sem pontuação, para
// casar perguntas equivalentes ("Qual o valor?" ≈ "qual o valor").
function cacheKeyOf(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
}

// Runtime AO VIVO do agente (spec 11.3/11.6). Quando chega uma mensagem num
// canal cujo modo (no horário atual) é "ai_agent" com um agente PUBLICADO, este
// módulo: planeja o turno (determinístico no DEV, mesma lógica do sandbox),
// EXECUTA ferramentas reais pelo backend (com validação e auditoria), responde
// pelo provedor e registra o uso. Se não houver agente de IA no canal, devolve
// null e a conversa segue para a fila humana (comportamento da Fase 2 intacto).

export type InboundContext = {
  conversationId: string;
  patientId: string;
  patientName: string;
  phone: string;
  clinicId: string;
  text: string;
  isNewConversation: boolean;
  returning?: boolean;
  clinicInfo: { businessHours: unknown; timezone: string } | null;
};

export type AgentRunResult = {
  handled: boolean;
  reply?: string;
  handoff?: boolean;
  toolKey?: string;
  toolOk?: boolean;
};

// Config de execução a partir do SNAPSHOT publicado (nunca do rascunho) — é isso
// que garante que editar um rascunho não afeta o agente ao vivo (§1.7).
type PublishedConfig = PlanConfig & { modelTier: AiModelTier };

function configFromSnapshot(snap: Record<string, unknown>): PublishedConfig {
  const s = (k: string) => (typeof snap[k] === "string" ? (snap[k] as string) : "");
  return {
    role: s("role") || "reception",
    instructions: s("instructions"),
    disclaimer: s("disclaimer"),
    guardrails: s("guardrails"),
    handoffWhen: s("handoffWhen"),
    knowledgeNote: s("knowledgeNote"),
    tools: Array.isArray(snap.tools) ? (snap.tools as string[]) : [],
    modelTier: (["economical", "balanced", "highest"].includes(snap.modelTier as string) ? (snap.modelTier as AiModelTier) : "balanced"),
    discountCeilingPct: typeof snap.discountCeilingPct === "number" ? snap.discountCeilingPct : 0,
  };
}

// Resolve o modo do canal WhatsApp no horário atual: quem atende (IA, chatbot de
// menu, humano) e qual agente/fluxo. Compartilhado pelos dois runtimes.
export type ChannelMode = { mode: string; agentId: string | null; flowId: string | null };
export async function resolveChannelMode(channel: WebhookChannel, clinicInfo: InboundContext["clinicInfo"]): Promise<ChannelMode | null> {
  const rows = await db
    .select()
    .from(aiChannelAssignments)
    .where(and(eq(aiChannelAssignments.companyId, channel.companyId), eq(aiChannelAssignments.channel, "whatsapp")))
    .limit(1);
  const a = rows[0];
  if (!a) return null;
  const business = clinicInfo ? isWithinBusinessHours(clinicInfo.businessHours as never, clinicInfo.timezone) : true;
  return {
    mode: business ? a.businessMode : a.afterMode,
    agentId: business ? a.businessAgentId : a.afterAgentId,
    flowId: business ? a.businessFlowId : a.afterFlowId,
  };
}

export async function runInboundAgent(channel: WebhookChannel, ctx: InboundContext): Promise<AgentRunResult> {
  const resolved = await resolveChannelMode(channel, ctx.clinicInfo);
  const agentId = resolved && resolved.mode === "ai_agent" ? resolved.agentId : null;
  if (!agentId) return { handled: false };

  // Agente precisa estar PUBLICADO e ter uma versão em produção.
  const agentRows = await db.select().from(aiAgents).where(and(eq(aiAgents.id, agentId), eq(aiAgents.companyId, channel.companyId))).limit(1);
  const agent = agentRows[0];
  if (!agent || agent.status !== "published" || agent.publishedVersion <= 0) return { handled: false };

  const verRows = await db
    .select({ snapshot: aiAgentVersions.snapshot })
    .from(aiAgentVersions)
    .where(and(eq(aiAgentVersions.agentId, agentId), eq(aiAgentVersions.version, agent.publishedVersion)))
    .limit(1);
  if (!verRows[0]) return { handled: false };
  const cfg = configFromSnapshot(verRows[0].snapshot);

  const planRows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, channel.companyId)).limit(1);
  const plan: PlanId = (planRows[0]?.plan as PlanId) ?? "profissional";

  // §10.2 preferência de cache da empresa (ligado por padrão).
  const routeRows = await db
    .select({ cachingEnabled: aiRoutingSettings.cachingEnabled, retrievalDepth: aiRoutingSettings.retrievalDepth })
    .from(aiRoutingSettings)
    .where(eq(aiRoutingSettings.companyId, channel.companyId))
    .limit(1);
  const cachingEnabled = routeRows[0]?.cachingEnabled ?? true;
  // §10 Profundidade de recuperação do conhecimento (minimal/standard/generous),
  // configurável pela clínica; alimenta o grounding da resposta generativa.
  const retrievalDepth = asDepth(routeRows[0]?.retrievalDepth);

  // §10.3 cota de IA do plano, enforçada no runtime (não só exibida no painel).
  // Conta as requisições do mês corrente; ao atingir o teto, a IA DEGRADA com
  // elegância: não gasta modelo e encaminha para um humano (o paciente nunca fica
  // sem resposta). O painel §10.4 usa a mesma contagem.
  const monthStart = saoPauloMonthStart();
  const usedRows = await db
    .select({ n: sql<number>`coalesce(sum(${aiUsageEvents.requests}),0)::int` })
    .from(aiUsageEvents)
    .where(and(eq(aiUsageEvents.companyId, channel.companyId), gte(aiUsageEvents.createdAt, monthStart)));
  const usedRequests = usedRows[0]?.n ?? 0;
  const planLimit = PLANS[plan].limits.ai;
  const quotaExceeded = planLimit > 0 && usedRequests >= planLimit;

  // Fase 8 §1 — memória curta: o flow do último turno do agente nesta conversa,
  // para dar continuidade a uma resposta curta de confirmação ("pode ser").
  const returning = ctx.returning ?? !ctx.isNewConversation;
  let lastFlow: string | null = null;
  // Memória curta para a geração: últimos turnos (paciente e agente) desta conversa.
  let recentTurns: GenReplyTurn[] = [];
  try {
    const convRows = await db
      .select({ id: aiConversations.id })
      .from(aiConversations)
      .where(and(eq(aiConversations.companyId, channel.companyId), eq(aiConversations.waConversationId, ctx.conversationId)))
      .limit(1);
    if (convRows[0]) {
      const turnRows = await db
        .select({ annotation: aiConversationTurns.annotation })
        .from(aiConversationTurns)
        .where(and(eq(aiConversationTurns.conversationId, convRows[0].id), eq(aiConversationTurns.role, "agent")))
        .orderBy(desc(aiConversationTurns.position))
        .limit(1);
      lastFlow = turnRows[0]?.annotation?.flow ?? null;

      const recent = await db
        .select({ role: aiConversationTurns.role, text: aiConversationTurns.text })
        .from(aiConversationTurns)
        .where(eq(aiConversationTurns.conversationId, convRows[0].id))
        .orderBy(desc(aiConversationTurns.position))
        .limit(6);
      recentTurns = recent.reverse().map((r) => ({ role: r.role === "agent" ? "agent" : "patient", text: r.text }));
    }
  } catch {
    // best-effort: a falta de memória não derruba o atendimento.
  }

  // Nomes de serviços ativos — reconhecimento de menção de serviço na mensagem.
  let serviceNames: string[] = [];
  try {
    const svc = await db
      .select({ name: services.name })
      .from(services)
      .where(and(eq(services.companyId, channel.companyId), eq(services.active, true)));
    serviceNames = svc.map((s) => s.name);
  } catch {
    // best-effort
  }

  // §1: compreende a mensagem pela interface única de NLU (determinística no DEV
  // e fallback; por modelo quando há credenciais) e planeja o turno com ela.
  // Cota estourada: a NLU por MODELO também gasta uma chamada de modelo (classifica
  // a intenção via OpenAI/Google). Rodá-la antes do gate de cota vazava custo —
  // um inquilino acima do limite seguia consumindo modelo a cada mensagem, sem ser
  // medido (requests=0 abaixo) e contrariando a própria auditoria "sem consumir
  // modelo". Sob cota estourada usa a interpretação DETERMINÍSTICA (gratuita); o
  // turno vira handoff de qualquer modo, então a intenção fina não muda o desfecho.
  const interp = quotaExceeded
    ? interpretDeterministic(ctx.text, { returning, lastFlow, serviceNames })
    : await resolveNlu().interpret(ctx.text, { returning, lastFlow, serviceNames });
  const planned = planAgentTurn(cfg, ctx.text, { returning, lastFlow }, interp, retrievalDepth);

  const toolCtx: ToolContext = {
    companyId: channel.companyId,
    clinicId: ctx.clinicId,
    agentId: agent.id,
    agentName: agent.name,
    agentRole: cfg.role,
    grantedTools: cfg.tools,
    plan,
    patientId: ctx.patientId,
    patientName: ctx.patientName,
    discountCeilingPct: cfg.discountCeilingPct ?? 0,
  };

  let reply = planned.reply;
  let handoff = planned.handoff;
  let toolOk: boolean | undefined;
  let toolResultText: string | undefined;
  let toolBlocked = false;
  // Sob cota estourada a IA não aciona ferramenta nem gasta modelo: só encaminha.
  const toolKey = quotaExceeded ? undefined : planned.tool?.key;

  if (quotaExceeded) {
    handoff = true;
    reply = "Vou te passar agora para a nossa equipe para seguir com o seu atendimento. Já direciono por aqui.";
    await logAudit(
      { id: null, name: `Agente: ${agent.name}`, companyId: channel.companyId },
      { action: "ai.quota.exceeded", targetType: "conversation", targetId: ctx.conversationId, targetLabel: ctx.patientName ?? ctx.phone, detail: `Limite de IA do plano atingido (${usedRequests}/${planLimit}); encaminhado para a equipe sem consumir modelo.` },
    );
  } else if (planned.tool) {
    const result = await executeAgentTool(toolCtx, planned.tool, ctx.text);
    toolOk = result.ok;
    toolResultText = result.confirmation || result.error;
    toolBlocked = !!result.blocked;
    if (result.ok && result.confirmation) {
      // A confirmação real substitui a resposta genérica do flow quando houve ação.
      reply = planned.tool.key === "handoff_human" ? planned.reply : `${planned.reply}\n\n${result.confirmation}`;
      if (result.data?.handoff) handoff = true;
    } else {
      // Bloqueada/adiada/erro → o agente não finge sucesso: encaminha ou explica.
      reply = result.error ? result.error : planned.reply;
      if (result.blocked || result.deferred) handoff = true;
    }
    // §3.4: qualificar um lead também o avança no funil, quando move_stage foi
    // concedida (respeitando least privilege: só move se a ferramenta existe).
    if (planned.tool.key === "qualify_lead" && result.ok && cfg.tools.includes("move_stage")) {
      await executeAgentTool(toolCtx, { key: "move_stage" }, ctx.text);
    }
  }

  // Fase 8 — Resposta GENERATIVA ancorada nos fatos do backend. A AÇÃO e a
  // DECISÃO seguem no backend (determinísticas e auditadas); o modelo só compõe a
  // linguagem. Mantém a resposta determinística segura em guardrail, handoff,
  // urgência/reclamação, cota estourada ou sem credencial de modelo. Num turno de
  // ação, o texto exato do backend (link/horário/confirmação) é anexado literal.
  // A resposta GENERATIVA é condicionada ao paciente (histórico da conversa deste
  // contato, via `history`) e não é determinística. Marca quando ela substitui a
  // resposta de flow, para NUNCA cacheá-la (ver abaixo).
  let generated = false;
  if (!quotaExceeded && !handoff && !planned.guardrail && aiConfigured()) {
    const toolConfirmation =
      planned.tool && toolOk && toolResultText && planned.tool.key !== "handoff_human" ? toolResultText : null;
    const gen = await generateAgentReply({
      agentName: agent.name,
      cfg,
      patientName: ctx.patientName,
      message: ctx.text,
      retrieved: planned.retrieved,
      toolConfirmation,
      history: recentTurns,
    });
    if (gen) {
      reply = gen;
      generated = true;
    }
  }

  // §10.2 Cache de resposta: só para turno informativo (sem ferramenta e sem
  // encaminhamento) cuja resposta é DETERMINÍSTICA. A chave do cache é só o texto
  // normalizado da mensagem (escopo empresa+agente) — NÃO o paciente. Uma resposta
  // generativa é composta a partir do HISTÓRICO da conversa DESTE contato, então
  // guardá-la sob a chave de texto compartilhada entregaria a resposta de um
  // paciente, verbatim, ao próximo que perguntasse o mesmo (vazamento entre
  // contatos) e ainda marcaria o turno como "cached" (custo 0) embora o modelo
  // TENHA sido chamado. Por isso só cacheamos quando a resposta NÃO é generativa —
  // o modo determinístico (flow/sandbox/sem credencial), que é o que o comentário
  // original pressupõe ("resposta determinística"). Em modo generativo o cache
  // simplesmente não entra (sem acerto, sem gravação), e o custo é tarifado certo.
  const cacheable = cachingEnabled && !quotaExceeded && !planned.tool && !handoff && !generated;
  let cached = false;
  if (cacheable) {
    const key = cacheKeyOf(ctx.text);
    const hit = await db
      .select({ id: aiResponseCache.id, response: aiResponseCache.response, hits: aiResponseCache.hits })
      .from(aiResponseCache)
      .where(and(eq(aiResponseCache.companyId, channel.companyId), eq(aiResponseCache.agentId, agent.id), eq(aiResponseCache.promptKey, key)))
      .limit(1);
    if (hit[0]) {
      cached = true;
      reply = hit[0].response;
      await db.update(aiResponseCache).set({ hits: hit[0].hits + 1, updatedAt: new Date() }).where(eq(aiResponseCache.id, hit[0].id));
    } else {
      await db.insert(aiResponseCache).values({ companyId: channel.companyId, agentId: agent.id, promptKey: key, response: reply, hits: 0 }).onConflictDoNothing();
    }
  }

  // §10.1 Roteamento: dado o nível que o agente exige para responder, o roteador
  // escolhe o modelo MAIS BARATO CAPAZ — possivelmente de outro provedor — atrás
  // de uma única interface. Só configuração define o catálogo; o runtime não sabe
  // de provedor.
  const picked = pickModelForTier(cfg.modelTier);

  // Responde pelo provedor e grava a mensagem de saída (mesmo padrão do inbox).
  const sent = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: ctx.phone, kind: "text", body: reply });
  await db.insert(waMessages).values({
    companyId: channel.companyId,
    conversationId: ctx.conversationId,
    channelId: channel.id,
    direction: "out",
    kind: "text",
    body: reply,
    providerMessageId: sent.ok ? sent.providerMessageId : null,
    status: sent.ok ? "sent" : "failed",
    statusDetail: sent.ok ? null : sent.error,
  });

  // Handoff → a conversa fica para um humano: não lida E a IA pausa (§6.2/§6.3),
  // para não falar por cima do atendente. Uma nota interna carrega o contexto
  // (motivo do encaminhamento) para quem assumir. Devolver para a IA despausa.
  await db
    .update(waConversations)
    .set({ lastMessageAt: new Date(), unread: handoff, aiPaused: handoff, channelId: channel.id })
    .where(eq(waConversations.id, ctx.conversationId));
  if (handoff) {
    const reason = planned.handoffReason ?? (planned.guardrail ? "dúvida clínica" : toolBlocked ? "ação não permitida à IA" : planned.flow === "questions" ? "reclamação/urgência" : "fora do escopo da IA");
    await db.insert(waConversationNotes).values({
      companyId: channel.companyId,
      conversationId: ctx.conversationId,
      authorId: null,
      authorName: `Agente: ${agent.name}`,
      body: `Transferido para atendimento humano (${reason}). Última mensagem do paciente: "${ctx.text.slice(0, 160)}".`,
    });
  }

  // Uso ao vivo por turno (alimenta o painel de uso/custo §10.4). Sob cota
  // estourada nada é tarifado (requests 0); num acerto de cache o custo é zero.
  await db.insert(aiUsageEvents).values({
    companyId: channel.companyId,
    clinicId: ctx.clinicId,
    agentId: agent.id,
    agentName: agent.name,
    channel: "whatsapp",
    modelTier: cfg.modelTier,
    provider: picked.provider,
    model: picked.model,
    cached,
    requests: quotaExceeded ? 0 : 1,
    costCents: quotaExceeded || cached ? 0 : picked.costCents,
  });

  // Monitoramento ao vivo (§5.3): espelha a conversa na central de conversas de
  // IA, com o desfecho e a anotação de cada turno (flow, conhecimento, ferramenta
  // e resultado, guardrail, handoff) — para o dono ver onde a IA agiu ou passou.
  const outcome = handoff ? "handed_off" : toolKey === "create_appointment" && toolOk ? "booked" : "resolved";
  const annotation: ConvTurnAnnotation = {
    flow: planned.flow,
    flowLabel: planned.flowLabel,
    retrieved: planned.retrieved,
    guardrail: planned.guardrail,
    handoff,
    understanding: { source: interp.source, intent: interp.intent, confidence: interp.confidence },
    ...(toolKey ? { tool: { key: toolKey, label: toolByKey[toolKey]?.label ?? toolKey, result: toolResultText, blocked: toolBlocked } } : {}),
  };
  try {
    const existing = await db
      .select({ id: aiConversations.id, messageCount: aiConversations.messageCount, hadGuardrail: aiConversations.hadGuardrail })
      .from(aiConversations)
      .where(and(eq(aiConversations.companyId, channel.companyId), eq(aiConversations.waConversationId, ctx.conversationId)))
      .limit(1);
    let monitorId: string;
    let basePos = 0;
    if (existing[0]) {
      monitorId = existing[0].id;
      basePos = existing[0].messageCount;
      await db
        .update(aiConversations)
        .set({ outcome, messageCount: existing[0].messageCount + 2, hadGuardrail: existing[0].hadGuardrail || !!planned.guardrail, agentId: agent.id, agentName: agent.name, handoffReason: handoff ? reply.slice(0, 160) : null })
        .where(eq(aiConversations.id, monitorId));
    } else {
      const [m] = await db
        .insert(aiConversations)
        .values({
          companyId: channel.companyId,
          clinicId: ctx.clinicId,
          agentId: agent.id,
          agentName: agent.name,
          channel: "whatsapp",
          waConversationId: ctx.conversationId,
          contactName: ctx.patientName,
          outcome,
          handoffReason: handoff ? reply.slice(0, 160) : null,
          hadGuardrail: !!planned.guardrail,
          messageCount: 2,
          startedAt: new Date(),
        })
        .returning({ id: aiConversations.id });
      monitorId = m.id;
    }
    await db.insert(aiConversationTurns).values([
      { conversationId: monitorId, companyId: channel.companyId, role: "patient", text: ctx.text, position: basePos + 1 },
      { conversationId: monitorId, companyId: channel.companyId, role: "agent", text: reply, annotation, position: basePos + 2 },
    ]);
  } catch {
    // monitoramento é best-effort: nunca derruba o atendimento.
  }

  return { handled: true, reply, handoff, toolKey, toolOk };
}
