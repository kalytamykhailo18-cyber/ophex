import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  chatbotFlows,
  chatbotFlowVersions,
  subscriptions,
  waConversations,
  waConversationNotes,
  waMessages,
} from "@/db/schema";
import { providerSend } from "@/lib/whatsapp/provider";
import { resolveChannelMode, type InboundContext } from "@/lib/ai/runtime";
import { executeAgentTool, type ToolContext } from "@/lib/ai/tools";
import type { FlowNode } from "@/lib/chatbot";
import type { PlanId } from "@/lib/billing";
import type { WebhookChannel } from "@/lib/whatsapp/inbound";

// Runtime AO VIVO do chatbot de menu (spec 11.7 / §7.3). Um fluxo fixo (sem IA)
// de mensagens e opções; quando chega a um nó de AÇÃO, dispara a MESMA ação de
// backend que o agente usa (via executeAgentTool, com validação e auditoria).
// Mantém um cursor por conversa (waConversations.chatbotNodeId) para navegar o
// menu. No fallback "human", encaminha para um atendente.

type Option = FlowNode["options"][number];

function presentNode(node: FlowNode): string {
  let r = (node.message || "").trim() || node.title || "";
  if (node.options && node.options.length) {
    r += (r ? "\n\n" : "") + node.options.map((o, i) => `${i + 1}) ${o.label}`).join("\n");
  }
  return r;
}

function matchOption(node: FlowNode, text: string): Option | null {
  const t = text.trim().toLowerCase();
  if (!node.options || !node.options.length) return null;
  // Texto vazio (mensagem só de espaços — o guard da entrada deixa passar "   "
  // porque é truthy) NÃO casa opção: sem isto, `label.includes("")` é sempre
  // verdadeiro e a PRIMEIRA opção era auto-selecionada, podendo disparar um nó de
  // AÇÃO (agendar/cobrar/mover etapa) que o paciente nunca escolheu. Vazio vira
  // "não entendi" (ou handoff), que é o correto para uma mensagem sem conteúdo.
  if (!t) return null;
  const num = /^(\d{1,2})/.exec(t);
  if (num) {
    const i = Number(num[1]) - 1;
    if (node.options[i]) return node.options[i];
  }
  return node.options.find((o) => o.label && (t.includes(o.label.toLowerCase()) || o.label.toLowerCase().includes(t))) ?? null;
}

export async function runMenuChatbot(channel: WebhookChannel, ctx: InboundContext): Promise<{ handled: boolean }> {
  const resolved = await resolveChannelMode(channel, ctx.clinicInfo);
  const flowId = resolved && resolved.mode === "menu_chatbot" ? resolved.flowId : null;
  if (!flowId) return { handled: false };

  const flowRows = await db.select().from(chatbotFlows).where(and(eq(chatbotFlows.id, flowId), eq(chatbotFlows.companyId, channel.companyId))).limit(1);
  const flow = flowRows[0];
  if (!flow || flow.status !== "published" || flow.publishedVersion <= 0) return { handled: false };

  const vRows = await db
    .select({ snapshot: chatbotFlowVersions.snapshot })
    .from(chatbotFlowVersions)
    .where(and(eq(chatbotFlowVersions.flowId, flowId), eq(chatbotFlowVersions.version, flow.publishedVersion)))
    .limit(1);
  const snap = vRows[0]?.snapshot as { flow?: { startNodeId?: string | null; fallback?: string }; nodes?: FlowNode[] } | undefined;
  if (!snap?.nodes?.length) return { handled: false };
  const byId = new Map(snap.nodes.map((n) => [n.id, n]));
  const startId = snap.flow?.startNodeId ?? null;
  const fallback = snap.flow?.fallback ?? "human";

  const convRows = await db.select({ cursor: waConversations.chatbotNodeId }).from(waConversations).where(eq(waConversations.id, ctx.conversationId)).limit(1);
  const cursor = convRows[0]?.cursor ?? null;

  const planRows = await db.select({ plan: subscriptions.plan }).from(subscriptions).where(eq(subscriptions.companyId, channel.companyId)).limit(1);
  const plan: PlanId = (planRows[0]?.plan as PlanId) ?? "profissional";
  const grantedTools = [...new Set(snap.nodes.filter((n) => n.kind === "action" && n.action).map((n) => n.action as string))];
  const toolCtx: ToolContext = {
    companyId: channel.companyId,
    clinicId: ctx.clinicId,
    agentId: flow.id,
    agentName: `Chatbot: ${flow.name}`,
    agentRole: "chatbot",
    grantedTools,
    plan,
    patientId: ctx.patientId,
    patientName: ctx.patientName,
    // O chatbot de menu não negocia desconto; teto 0 (nenhum desconto autorizado).
    discountCeilingPct: 0,
  };

  // Processa um nó para o qual estamos indo: ação → executa a ferramenta real;
  // menu/mensagem → apresenta. Limita a profundidade para não haver loop.
  async function advanceInto(node: FlowNode | undefined, depth: number): Promise<{ reply: string; cursor: string | null; handoff: boolean; actionKey?: string }> {
    if (!node || depth > 6) return { reply: "Vou te passar para a nossa equipe.", cursor: null, handoff: true };
    if (node.kind === "handoff") {
      return { reply: (node.message || "").trim() || "Vou te passar para a nossa equipe.", cursor: null, handoff: true };
    }
    if (node.kind === "action" && node.action) {
      const res = await executeAgentTool(toolCtx, { key: node.action }, ctx.text);
      let reply = res.ok ? res.confirmation ?? "" : res.error ?? "";
      let handoff = !!(res.blocked || res.deferred);
      const next = node.nextNodeId ? byId.get(node.nextNodeId) : undefined;
      if (next) {
        const r = await advanceInto(next, depth + 1);
        return { reply: `${reply}${reply && r.reply ? "\n\n" : ""}${r.reply}`, cursor: r.cursor, handoff: handoff || r.handoff, actionKey: node.action };
      }
      return { reply, cursor: null, handoff: handoff || fallback === "human", actionKey: node.action };
    }
    // mensagem/menu
    const reply = presentNode(node);
    if (node.options && node.options.length) return { reply, cursor: node.id, handoff: false };
    if (node.nextNodeId) {
      const nx = byId.get(node.nextNodeId);
      if (nx) {
        const r = await advanceInto(nx, depth + 1);
        return { reply: `${reply}${reply && r.reply ? "\n\n" : ""}${r.reply}`, cursor: r.cursor, handoff: r.handoff, actionKey: r.actionKey };
      }
    }
    return { reply, cursor: null, handoff: fallback === "human" };
  }

  let out: { reply: string; cursor: string | null; handoff: boolean; actionKey?: string };
  const node = cursor ? byId.get(cursor) : undefined;
  if (!node) {
    // Primeiro turno (ou cursor perdido): apresenta o nó inicial.
    out = await advanceInto(startId ? byId.get(startId) : undefined, 0);
  } else {
    const opt = matchOption(node, ctx.text);
    if (!opt) {
      if (fallback === "human") out = { reply: "Não consegui te entender. Vou te passar para a nossa equipe.", cursor: null, handoff: true };
      else out = { reply: `Não entendi. ${presentNode(node)}`, cursor: cursor, handoff: false };
    } else {
      out = await advanceInto(opt.targetNodeId ? byId.get(opt.targetNodeId) : undefined, 0);
    }
  }

  const sent = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: ctx.phone, kind: "text", body: out.reply });
  await db.insert(waMessages).values({
    companyId: channel.companyId,
    conversationId: ctx.conversationId,
    channelId: channel.id,
    direction: "out",
    kind: "text",
    body: out.reply,
    providerMessageId: sent.ok ? sent.providerMessageId : null,
    status: sent.ok ? "sent" : "failed",
    statusDetail: sent.ok ? null : sent.error,
  });
  await db
    .update(waConversations)
    .set({ lastMessageAt: new Date(), unread: out.handoff, aiPaused: out.handoff, chatbotNodeId: out.cursor, channelId: channel.id })
    .where(eq(waConversations.id, ctx.conversationId));
  if (out.handoff) {
    await db.insert(waConversationNotes).values({
      companyId: channel.companyId,
      conversationId: ctx.conversationId,
      authorId: null,
      authorName: `Chatbot: ${flow.name}`,
      body: "Chatbot encaminhou para atendimento humano.",
    });
  }
  return { handled: true };
}
