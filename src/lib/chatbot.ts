// Chatbot de menu (spec 11.6) — helpers puros: rótulos de nó, catálogo de ações
// (reaproveita o de agentes), validação (sem becos sem saída / nós inalcançáveis
// / ação além do plano) e templates de blocos reutilizáveis.

import { toolByKey, planAllowsTool } from "@/lib/ai-agents";
import type { PlanId } from "@/lib/billing";
import type { ChatbotNodeKind, ChatbotOption } from "@/db/schema";

export const nodeKindLabel: Record<string, string> = {
  message: "Menu / mensagem",
  action: "Ação",
  handoff: "Passar para humano",
};
export const nodeKindBadge: Record<string, string> = {
  message: "badge-info",
  action: "badge-warn",
  handoff: "badge-accent",
};

export const fallbackLabel: Record<string, string> = {
  human: "Passar para um humano",
  ai: "Passar para a IA (se houver agente)",
};

// Ações que um nó de ação pode chamar (subconjunto do catálogo de tools dos
// agentes — mesmas regras de risco e de plano). "handoff_human" é tratado pelo
// próprio tipo de nó handoff, então fica de fora.
export const CHATBOT_ACTION_KEYS = ["check_availability", "create_appointment", "reschedule_appointment", "generate_payment_link", "cancel_appointment"];
export function chatbotActions() {
  return CHATBOT_ACTION_KEYS.map((k) => toolByKey[k]).filter(Boolean);
}

// Canais (mesma lista leve dos agentes).
export const CHANNEL_OPTIONS = ["whatsapp", "instagram", "email"];
export const channelLabel: Record<string, string> = { whatsapp: "WhatsApp", instagram: "Instagram", email: "E-mail" };

export type FlowNode = {
  id: string;
  kind: ChatbotNodeKind;
  title: string;
  message: string;
  action: string | null;
  options: ChatbotOption[];
  nextNodeId: string | null;
};

export type FlowValidation = { code: string; message: string; nodeId?: string };

// Validação antes de publicar (spec 11.6): nó inicial definido, toda opção/next
// aponta para um nó existente, nenhum nó inalcançável, toda ação dentro do plano,
// e todo caminho termina em resposta ou em humano (sem beco sem saída).
export function validateFlow(
  flow: { startNodeId: string | null; fallback: string },
  nodes: FlowNode[],
  plan: PlanId,
): FlowValidation[] {
  const issues: FlowValidation[] = [];
  const byId = new Map(nodes.map((n) => [n.id, n]));

  if (nodes.length === 0) {
    issues.push({ code: "no_nodes", message: "O fluxo não tem nenhum nó. Adicione ao menos uma mensagem inicial." });
    return issues;
  }
  if (!flow.startNodeId || !byId.has(flow.startNodeId)) {
    issues.push({ code: "no_start", message: "Defina o nó inicial do fluxo (a primeira mensagem ao paciente)." });
  }

  // Alvos de opções / próximo nó precisam existir.
  for (const n of nodes) {
    for (const o of n.options) {
      if (!o.targetNodeId || !byId.has(o.targetNodeId)) {
        issues.push({ code: "dangling_option", message: `O menu "${n.title}" tem a opção "${o.label || "(sem rótulo)"}" sem destino válido.`, nodeId: n.id });
      }
    }
    if (n.kind === "action") {
      if (!n.action || !toolByKey[n.action]) {
        issues.push({ code: "action_missing", message: `O nó de ação "${n.title}" não tem uma ação válida escolhida.`, nodeId: n.id });
      } else if (!planAllowsTool(plan, n.action)) {
        issues.push({ code: "action_plan", message: `A ação "${toolByKey[n.action].label}" do nó "${n.title}" não está disponível no plano atual.`, nodeId: n.id });
      }
      if (n.nextNodeId && !byId.has(n.nextNodeId)) {
        issues.push({ code: "dangling_next", message: `O nó de ação "${n.title}" aponta para um próximo nó inexistente.`, nodeId: n.id });
      }
    }
    // Beco sem saída: um menu sem opções e sem próximo nó, que não é um nó de
    // resposta terminal explícito (mensagem terminal é permitida como "resposta").
    if (n.kind === "message" && n.options.length === 0 && !n.nextNodeId && !n.message.trim()) {
      issues.push({ code: "empty_node", message: `O nó "${n.title}" não tem mensagem nem opções (beco sem saída).`, nodeId: n.id });
    }
  }

  // Nós inalcançáveis a partir do início.
  if (flow.startNodeId && byId.has(flow.startNodeId)) {
    const reached = new Set<string>();
    const stack = [flow.startNodeId];
    while (stack.length) {
      const id = stack.pop()!;
      if (reached.has(id)) continue;
      reached.add(id);
      const n = byId.get(id);
      if (!n) continue;
      for (const o of n.options) if (o.targetNodeId && byId.has(o.targetNodeId)) stack.push(o.targetNodeId);
      if (n.nextNodeId && byId.has(n.nextNodeId)) stack.push(n.nextNodeId);
    }
    for (const n of nodes) {
      if (!reached.has(n.id)) issues.push({ code: "unreachable", message: `O nó "${n.title}" está inalcançável: nenhuma opção leva a ele.`, nodeId: n.id });
    }
  }
  return issues;
}

// Template de primeiro uso: menu de abertura + horário + endereço + agendamento.
export type FlowTemplate = { key: string; title: string; description: string };
export const FLOW_TEMPLATES: FlowTemplate[] = [
  { key: "reception", title: "Recepção (menu de abertura)", description: "Menu inicial com agendar, horário/endereço e falar com atendente." },
];

export type { ChatbotOption };
