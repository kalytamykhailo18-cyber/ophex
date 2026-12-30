// Agentes de IA (spec 11) — helpers puros (sem imports server-only): catálogo de
// ferramentas (tools), níveis de modelo/custo, flows, gating por plano e a
// validação-antes-de-publicar. Consumidos pelo servidor e pela UI do construtor.

import type { PlanId } from "@/lib/billing";
import type { AiAgentStatus, AiAgentRole, AiModelTier, AgentFlow } from "@/db/schema";

export const agentStatusLabel: Record<string, string> = {
  draft: "Rascunho",
  published: "Publicado",
  paused: "Pausado",
};
export const agentStatusBadge: Record<string, string> = {
  draft: "badge-muted",
  published: "badge-success",
  paused: "badge-warn",
};

export const agentRoleLabel: Record<string, string> = {
  reception: "Recepção e agendamento",
  sales: "Vendas",
  follow_up: "Acompanhamento",
  support: "Suporte",
};

// Presets de tom (linguagem simples; o gestor também pode escrever o próprio).
export const TONE_PRESETS = ["Cordial e objetivo", "Formal e respeitoso", "Acolhedor e próximo", "Direto e eficiente"];

// Níveis de modelo em linguagem de resultado, não de modelo cru (spec 11.0/11.8).
export const MODEL_TIERS: { key: AiModelTier; label: string; hint: string }[] = [
  { key: "economical", label: "Economia", hint: "Menor custo. Ideal para triagem e respostas simples." },
  { key: "balanced", label: "Equilíbrio", hint: "Bom custo-benefício para o dia a dia da recepção." },
  { key: "highest", label: "Melhor qualidade", hint: "Respostas mais sofisticadas. Maior custo por conversa." },
];
export const modelTierLabel: Record<string, string> = Object.fromEntries(MODEL_TIERS.map((m) => [m.key, m.label]));

// Risco de uma ferramenta: segura (padrão), dinheiro, ou destrutiva. Dinheiro e
// destrutivas vêm DESLIGADAS e exigem concessão explícita (least privilege).
export type ToolRisk = "safe" | "money" | "destructive";

export type ToolDef = {
  key: string;
  label: string;
  desc: string; // descrição em uma linha, em linguagem de clínica
  risk: ToolRisk;
  // Plano mínimo que libera a ferramenta (gating por plano).
  minPlan: PlanId;
};

// Catálogo de ações de backend que um agente pode chamar. A IA nunca grava a
// partir de texto livre: ela pede uma destas ações e o backend valida.
export const TOOL_CATALOG: ToolDef[] = [
  { key: "check_availability", label: "Consultar horários", desc: "Ver os horários livres na agenda.", risk: "safe", minPlan: "essencial" },
  { key: "create_appointment", label: "Agendar consulta", desc: "Marcar uma consulta (confirmada pelo backend).", risk: "safe", minPlan: "essencial" },
  { key: "reschedule_appointment", label: "Remarcar consulta", desc: "Mudar o horário de uma consulta existente.", risk: "safe", minPlan: "essencial" },
  { key: "qualify_lead", label: "Qualificar paciente", desc: "Registrar o que o paciente precisa e a urgência.", risk: "safe", minPlan: "essencial" },
  { key: "move_stage", label: "Mover no funil", desc: "Avançar o paciente de etapa no funil.", risk: "safe", minPlan: "essencial" },
  { key: "create_task", label: "Criar tarefa", desc: "Abrir uma tarefa para a equipe humana.", risk: "safe", minPlan: "essencial" },
  { key: "handoff_human", label: "Passar para um humano", desc: "Transferir a conversa para a equipe.", risk: "safe", minPlan: "essencial" },
  { key: "generate_payment_link", label: "Gerar link de pagamento", desc: "Enviar uma cobrança (PIX/boleto/link) ao paciente.", risk: "money", minPlan: "profissional" },
  { key: "check_payment_status", label: "Consultar status de pagamento", desc: "Ver se a cobrança do paciente foi paga (só leitura; nunca confirma por texto).", risk: "safe", minPlan: "profissional" },
  { key: "lookup_service_info", label: "Consultar serviços e valores", desc: "Responder preço, duração e regras de um serviço, a partir do catálogo da clínica (só leitura).", risk: "safe", minPlan: "essencial" },
  { key: "cancel_appointment", label: "Cancelar consulta", desc: "Cancelar uma consulta marcada.", risk: "destructive", minPlan: "profissional" },
  { key: "refund_payment", label: "Estornar pagamento", desc: "Devolver um valor já pago.", risk: "destructive", minPlan: "premium" },
];
export const toolByKey: Record<string, ToolDef> = Object.fromEntries(TOOL_CATALOG.map((t) => [t.key, t]));

export const toolRiskLabel: Record<ToolRisk, string> = { safe: "Padrão", money: "Dinheiro", destructive: "Sensível" };
export const toolRiskBadge: Record<ToolRisk, string> = { safe: "badge-muted", money: "badge-warn", destructive: "badge-danger" };

// Flows (situações) padrão de um agente (spec 11.2).
export const FLOW_KEYS = ["new_patient", "returning_patient", "scheduling", "payment", "questions", "follow_up"] as const;
export const flowLabel: Record<string, string> = {
  new_patient: "Paciente novo",
  returning_patient: "Paciente de retorno",
  scheduling: "Agendamento",
  payment: "Pagamento",
  questions: "Dúvidas",
  follow_up: "Acompanhamento",
};
export function defaultFlows(): AgentFlow[] {
  return FLOW_KEYS.map((key) => ({ key, enabled: key !== "payment", instructions: "" }));
}

// Canais onde o agente pode responder (fatia leve; a grade completa é 11.9).
export const CHANNEL_OPTIONS = ["whatsapp", "instagram", "email"];
export const channelLabel: Record<string, string> = { whatsapp: "WhatsApp", instagram: "Instagram", email: "E-mail" };

// Gating por plano -----------------------------------------------------------
export const PLANS_HINT: Record<PlanId, string> = {
  essencial: "plano Essencial",
  profissional: "plano Profissional",
  premium: "plano Premium",
};
const PLAN_RANK: Record<PlanId, number> = { essencial: 0, profissional: 1, premium: 2 };
export function planAllowsTool(plan: PlanId, toolKey: string): boolean {
  const t = toolByKey[toolKey];
  return !!t && PLAN_RANK[plan] >= PLAN_RANK[t.minPlan];
}
export function planAllowsTier(plan: PlanId, tier: AiModelTier): boolean {
  if (tier === "highest") return PLAN_RANK[plan] >= PLAN_RANK["profissional"];
  return true;
}

// Config mínima que a validação examina (um subconjunto do registro do agente).
export type AgentConfigView = {
  role: AiAgentRole;
  instructions: string;
  disclaimer: string;
  handoffWhen: string;
  tools: string[];
  knowledgeNote: string;
};

export type PublishIssue = { code: string; message: string; step: string };

// Validação-antes-de-publicar (spec 11.2): bloqueia com uma lista específica se
// algo inseguro ou incompleto estiver configurado; cada item aponta o passo.
export function validateForPublish(a: AgentConfigView): PublishIssue[] {
  const issues: PublishIssue[] = [];
  if (!a.instructions.trim()) {
    issues.push({ code: "no_instructions", message: "Defina as instruções e os objetivos do agente.", step: "instrucoes" });
  }
  if (!a.disclaimer.trim()) {
    issues.push({ code: "no_disclaimer", message: "O aviso obrigatório (disclaimer) não pode ficar vazio.", step: "restricoes" });
  }
  const hasRisky = a.tools.some((k) => toolByKey[k] && toolByKey[k].risk !== "safe");
  if (hasRisky && !a.handoffWhen.trim()) {
    issues.push({ code: "risky_no_handoff", message: "Uma ferramenta sensível (dinheiro/cancelamento) está ligada sem regra de passagem para humano. Defina o handoff.", step: "handoff" });
  }
  if (a.role === "sales" && !a.knowledgeNote.trim()) {
    issues.push({ code: "sales_no_knowledge", message: "Um agente de vendas precisa de conhecimento (serviços, preços) para não inventar. Adicione conhecimento.", step: "conhecimento" });
  }
  if (!a.tools.includes("handoff_human")) {
    issues.push({ code: "no_handoff_tool", message: "Todo agente precisa poder passar para um humano. Habilite a ferramenta de handoff.", step: "ferramentas" });
  }
  return issues;
}

// Templates de primeiro uso (spec 11.1): guiam o gestor a criar o primeiro agente.
export type AgentTemplate = {
  key: string;
  title: string;
  description: string;
  role: AiAgentRole;
  seed: Partial<AgentConfigView> & { tone?: string; tools?: string[]; disclaimer?: string; instructions?: string; salesBehavior?: string; guardrails?: string; handoffWhen?: string };
};
export const AGENT_TEMPLATES: AgentTemplate[] = [
  {
    key: "reception",
    title: "Recepção e agendamento",
    description: "Responde dúvidas comuns, consulta horários e marca consultas; passa para um humano quando foge do script.",
    role: "reception",
    seed: {
      tone: "Cordial e objetivo",
      instructions: "Receber o paciente, entender o que ele precisa e ajudar a marcar uma consulta. Confirmar nome e contato. Não dar orientação clínica.",
      disclaimer: "Sou um assistente virtual da clínica. Não substituo uma avaliação médica.",
      guardrails: "Nunca dar diagnóstico ou orientação clínica. Nunca prometer resultado. Não informar preço que não esteja no conhecimento.",
      handoffWhen: "Dúvida clínica, reclamação, pedido fora do script, ou a pedido do paciente.",
      tools: ["check_availability", "create_appointment", "qualify_lead", "create_task", "handoff_human"],
    },
  },
  {
    key: "sales",
    title: "Vendas e captação",
    description: "Apresenta serviços, contorna objeções comuns e conduz o agendamento com pagamento; exige conhecimento de preços.",
    role: "sales",
    seed: {
      tone: "Acolhedor e próximo",
      instructions: "Apresentar os serviços da clínica, tirar dúvidas de valor e conduzir ao agendamento. Qualificar o interesse antes de propor horário.",
      salesBehavior: "Apresentar o serviço pelo benefício, não pelo preço. Diante de objeção de preço, reforçar valor e oferecer opção. Nunca pressionar.",
      disclaimer: "Sou um assistente virtual da clínica. Não substituo uma avaliação médica.",
      guardrails: "Não prometer resultado. Não informar preço fora do conhecimento. Não dar orientação clínica.",
      handoffWhen: "Negociação de valor fora da tabela, reclamação, ou a pedido do paciente.",
      tools: ["check_availability", "create_appointment", "qualify_lead", "move_stage", "create_task", "handoff_human"],
      knowledgeNote: "",
    },
  },
  {
    key: "follow_up",
    title: "Acompanhamento pós-consulta",
    description: "Faz o follow-up combinado, confirma retornos e abre tarefas para a equipe quando necessário.",
    role: "follow_up",
    seed: {
      tone: "Acolhedor e próximo",
      instructions: "Acompanhar o paciente após a consulta, confirmar como está e lembrar de retornos. Encaminhar dúvidas clínicas a um humano.",
      disclaimer: "Sou um assistente virtual da clínica. Não substituo uma avaliação médica.",
      guardrails: "Nunca dar orientação clínica. Não insistir após pedido de parar.",
      handoffWhen: "Qualquer sinal clínico de piora, dúvida clínica, ou a pedido do paciente.",
      tools: ["qualify_lead", "create_task", "handoff_human"],
    },
  },
];
export const templateByKey: Record<string, AgentTemplate> = Object.fromEntries(AGENT_TEMPLATES.map((t) => [t.key, t]));

export type { AiAgentStatus, AiAgentRole, AiModelTier, AgentFlow };
