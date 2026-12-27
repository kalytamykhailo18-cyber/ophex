import "server-only";

// Fase 8 — Camada de RESPOSTA GENERATIVA do agente que fala com o paciente.
//
// Princípio de segurança (exigência do cliente: "nunca inventar"): a AÇÃO e a
// DECISÃO continuam no backend (determinísticas, validadas e auditadas — ver
// runtime.ts e tools.ts). O modelo aqui só COMPÕE A LINGUAGEM. Nenhum fato
// sensível (preço, horário, data, link de pagamento, confirmação de consulta) é
// gerado pelo modelo:
//   - num turno de AÇÃO, o modelo escreve apenas uma abertura curta e o texto
//     EXATO do backend é anexado literalmente;
//   - num turno INFORMATIVO, o modelo responde ancorado SOMENTE no conhecimento
//     recuperado da base do agente (nunca além dele).
//
// Sem credencial de modelo (aiConfigured=false) ou em qualquer erro, devolve
// null: o chamador mantém a resposta determinística — o atendimento nunca trava
// e o sandbox/testes seguem determinísticos.

import { chat, aiConfigured } from "@/lib/ai";
import type { PlanConfig } from "@/lib/ai/agent-plan";

const ROLE_PT: Record<string, string> = {
  reception: "recepcionista virtual",
  recepcao: "recepcionista virtual",
  sales: "atendente comercial",
  comercial: "atendente comercial",
  support: "atendente de suporte",
  suporte: "atendente de suporte",
};

export type GenReplyTurn = { role: "patient" | "agent"; text: string };

export type GenReplyInput = {
  agentName: string;
  cfg: PlanConfig;
  patientName?: string | null;
  message: string;
  retrieved: string[];
  // Texto EXATO do backend quando houve ação (link de pagamento, confirmação de
  // agendamento, horários). Quando presente, o modelo escreve só a abertura e
  // este texto é anexado LITERAL.
  toolConfirmation?: string | null;
  history?: GenReplyTurn[];
};

function persona(agentName: string, cfg: PlanConfig): string {
  const role = ROLE_PT[cfg.role] ?? "atendente virtual";
  const parts = [`Você é ${agentName}, ${role} de uma clínica de saúde, atendendo pelo WhatsApp.`];
  if (cfg.instructions?.trim()) parts.push(`Orientações da clínica: ${cfg.instructions.trim()}`);
  return parts.join(" ");
}

function historyText(agentName: string, history?: GenReplyTurn[]): string {
  if (!history?.length) return "";
  return history
    .slice(-6)
    .map((h) => `${h.role === "patient" ? "Paciente" : agentName}: ${h.text}`)
    .join("\n");
}

// Gera a resposta ao paciente. Retorna null para o chamador manter o determinístico.
export async function generateAgentReply(input: GenReplyInput): Promise<string | null> {
  if (!aiConfigured()) return null;
  const { agentName, cfg, message, retrieved, toolConfirmation, history } = input;
  const sys = persona(agentName, cfg);
  const convo = historyText(agentName, history);

  // --- Turno de AÇÃO: fatos vêm do backend; o modelo só abre a frase. ---
  if (toolConfirmation && toolConfirmation.trim()) {
    const rules =
      "Escreva APENAS uma frase curta e calorosa de abertura, em português do Brasil, como no WhatsApp. " +
      "NÃO inclua valores, datas, horários nem links: eles serão adicionados logo em seguida. " +
      "Não cumprimente de novo se a conversa já começou. Sem emojis. Não use travessão.";
    const user = [
      convo ? `Conversa até aqui:\n${convo}` : "",
      `Mensagem do paciente: ${message}`,
      'Contexto: o sistema acabou de executar uma ação para o paciente. Abra a resposta de forma natural (ex.: "Perfeito!", "Prontinho,").',
      rules,
    ]
      .filter(Boolean)
      .join("\n\n");
    try {
      const lead = (await chat([{ role: "system", content: sys }, { role: "user", content: user }], { maxTokens: 120 })).trim();
      const clean = lead.split("\n")[0].trim();
      return clean ? `${clean}\n\n${toolConfirmation.trim()}` : null;
    } catch {
      return null;
    }
  }

  // --- Turno INFORMATIVO / venda: resposta completa, ancorada no conhecimento. ---
  const rules = [
    "Responda em português do Brasil, curto e natural, caloroso, como uma pessoa no WhatsApp. Sem emojis. Não use travessão.",
    "Responda a TODAS as perguntas do paciente. Se ele fez mais de uma pergunta na mensagem, responda cada uma delas antes de encerrar.",
    "Use SOMENTE as informações fornecidas abaixo. NUNCA invente preços, valores, horários, datas ou links.",
    "Antes de dizer que vai confirmar com a equipe, verifique se a resposta já está nas informações abaixo. Se a informação estiver listada, use-a diretamente e NÃO diga que vai confirmar. Só diga que vai confirmar com a equipe quando a informação realmente não constar abaixo.",
    "Nunca dê orientação clínica ou médica.",
    "Depois de responder, conduza o atendimento para o próximo passo (agendar, enviar o link de pagamento, confirmar).",
  ].join(" ");
  const facts = retrieved?.length
    ? "Informações da clínica (base para a resposta):\n" + retrieved.map((r) => `- ${r}`).join("\n")
    : "(Sem informações específicas disponíveis. Responda de forma geral e útil, conduzindo o atendimento, sem inventar dados.)";
  const user = [
    convo ? `Conversa até aqui:\n${convo}` : "",
    `Mensagem do paciente agora: ${message}`,
    facts,
    "Escreva apenas a resposta ao paciente.",
  ]
    .filter(Boolean)
    .join("\n\n");
  try {
    const out = (await chat([{ role: "system", content: `${sys}\n\nREGRAS: ${rules}` }, { role: "user", content: user }], { maxTokens: 500 })).trim();
    return out || null;
  } catch {
    return null;
  }
}
