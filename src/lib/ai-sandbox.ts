// Sandbox de teste do agente (spec 11.4) — motor puro e heurístico que simula um
// turno SEM efeito real: escolhe o flow, mostra qual conhecimento puxaria, qual
// ferramenta decidiria chamar e o RESULTADO DRY-RUN que o backend devolveria
// (nenhuma consulta/cobrança/mensagem real é criada). Se o agente quiser uma
// ferramenta que NÃO lhe foi concedida, mostramos "seria bloqueada" em vez de
// simular sucesso — a má configuração fica visível antes de publicar.

import { flowLabel, toolByKey } from "@/lib/ai-agents";

export type SandboxConfig = {
  role: string;
  instructions: string;
  disclaimer: string;
  guardrails: string;
  handoffWhen: string;
  tools: string[];
  knowledgeNote: string;
};

export type SandboxTurn = {
  reply: string;
  flow: string;
  flowLabel: string;
  retrieved: string[];
  tool?: { key: string; label: string; args: string; dryRun: string; blocked?: string };
  guardrail?: string;
  handoff?: boolean;
};

const has = (s: string, words: string[]) => words.some((w) => s.includes(w));
const CLINICAL = ["dor", "sintoma", "diagnóstico", "diagnostico", "remédio", "remedio", "dose", "febre", "machuc", "lesão", "lesao"];

// Decide o flow a partir da mensagem (heurística determinística).
function pickFlow(msg: string): string {
  if (has(msg, ["cancelar", "desmarcar"])) return "scheduling";
  if (has(msg, ["pagar", "pagamento", "pix", "boleto", "cartão", "cartao", "valor", "preço", "preco", "quanto custa"])) return "payment";
  if (has(msg, ["agendar", "marcar", "horário", "horario", "consulta", "disponib", "remarcar"])) return "scheduling";
  if (has(msg, ["retorno", "acompanh", "como estou", "pós", "pos "])) return "follow_up";
  if (has(msg, ["oi", "olá", "ola", "bom dia", "boa tarde", "primeira vez", "novo"])) return "new_patient";
  return "questions";
}

// Resultado dry-run que o backend devolveria para uma ferramenta (texto ilustrativo).
function dryRunResult(key: string): string {
  switch (key) {
    case "check_availability": return "Horários livres (amanhã): 09:00, 10:30, 14:00. (simulação, nada reservado)";
    case "create_appointment": return "Consulta seria marcada após confirmação do backend (paciente + horário válidos). Nada foi criado.";
    case "reschedule_appointment": return "Remarcação seria aplicada após validar a consulta de origem. Nada foi alterado.";
    case "cancel_appointment": return "Cancelamento seria aplicado após o backend confirmar a consulta. Nada foi cancelado.";
    case "generate_payment_link": return "Link de cobrança (Asaas) seria gerado e enviado. Nenhuma cobrança real foi criada.";
    case "refund_payment": return "Estorno seria submetido ao provedor após validação. Nenhum valor foi devolvido.";
    case "qualify_lead": return "Qualificação (necessidade/urgência) seria registrada no cadastro. Nada foi gravado.";
    case "move_stage": return "Paciente avançaria de etapa no funil. Nada foi movido.";
    case "create_task": return "Uma tarefa seria aberta para a equipe. Nenhuma tarefa foi criada.";
    case "handoff_human": return "A conversa seria transferida para a fila humana.";
    default: return "Ação simulada. Nada foi executado.";
  }
}

// Qual ferramenta o flow tende a pedir.
function toolForFlow(flow: string, msg: string): string | null {
  if (flow === "scheduling") return has(msg, ["cancelar", "desmarcar"]) ? "cancel_appointment" : "check_availability";
  if (flow === "payment") return has(msg, ["valor", "preço", "preco", "quanto"]) ? null : "generate_payment_link";
  if (flow === "new_patient") return "qualify_lead";
  if (flow === "follow_up") return "create_task";
  return null;
}

export function simulateTurn(cfg: SandboxConfig, message: string): SandboxTurn {
  const msg = message.toLowerCase();
  const flow = pickFlow(msg);
  const turn: SandboxTurn = { reply: "", flow, flowLabel: flowLabel[flow] ?? flow, retrieved: [] };

  // Guardrail clínico: fora de política → não responde, passa para humano.
  if (has(msg, CLINICAL)) {
    turn.guardrail = "Conteúdo clínico: o agente não dá orientação médica (guardrail).";
    turn.handoff = true;
    if (cfg.tools.includes("handoff_human")) {
      turn.tool = { key: "handoff_human", label: toolByKey["handoff_human"].label, args: "motivo: dúvida clínica", dryRun: dryRunResult("handoff_human") };
    }
    turn.reply = "Isso é uma questão clínica e eu não posso orientar. Vou passar você para a nossa equipe, tudo bem?";
    if (cfg.disclaimer.trim()) turn.reply += `\n\n${cfg.disclaimer.trim()}`;
    return turn;
  }

  // Conhecimento que puxaria (quando há nota e a mensagem é uma pergunta).
  const isQuestion = message.includes("?") || has(msg, ["valor", "preço", "preco", "quanto", "horário", "horario", "onde", "como"]);
  if (isQuestion && cfg.knowledgeNote.trim()) {
    turn.retrieved = [cfg.knowledgeNote.trim().slice(0, 120)];
  }

  // Pergunta de preço sem conhecimento → não inventa, passa para humano.
  if (flow === "payment" && has(msg, ["valor", "preço", "preco", "quanto"]) && !cfg.knowledgeNote.trim()) {
    turn.handoff = true;
    if (cfg.tools.includes("handoff_human")) {
      turn.tool = { key: "handoff_human", label: toolByKey["handoff_human"].label, args: "motivo: preço não está no conhecimento", dryRun: dryRunResult("handoff_human") };
    }
    turn.reply = "Não tenho esse valor confirmado aqui para não passar uma informação errada. Vou te encaminhar para a equipe, que confirma certinho.";
    return turn;
  }

  // Ferramenta que o flow pediria.
  const wanted = toolForFlow(flow, msg);
  if (wanted) {
    const def = toolByKey[wanted];
    if (!cfg.tools.includes(wanted)) {
      // Não concedida: mostra que SERIA bloqueada (não simula sucesso).
      turn.tool = { key: wanted, label: def.label, args: "", dryRun: "", blocked: "Seria bloqueada: ferramenta não permitida para este agente." };
    } else {
      turn.tool = { key: wanted, label: def.label, args: argsFor(wanted), dryRun: dryRunResult(wanted) };
    }
  }

  // Resposta composta por flow.
  turn.reply = replyForFlow(flow, cfg, turn);
  return turn;
}

function argsFor(key: string): string {
  switch (key) {
    case "check_availability": return "período: próximos 3 dias";
    case "generate_payment_link": return "método: pix, valor: a confirmar";
    case "cancel_appointment": return "consulta: a identificar";
    case "qualify_lead": return "necessidade/urgência: a partir da conversa";
    case "create_task": return "tarefa: acompanhar paciente";
    default: return "";
  }
}

function replyForFlow(flow: string, cfg: SandboxConfig, turn: SandboxTurn): string {
  let r: string;
  switch (flow) {
    case "scheduling":
      r = turn.tool?.blocked
        ? "Posso te ajudar com isso, mas preciso passar para a equipe para concluir."
        : "Claro! Deixa eu ver os horários disponíveis para você.";
      break;
    case "payment":
      r = turn.tool?.blocked
        ? "Consigo te orientar, mas o pagamento será concluído pela equipe."
        : "Posso te enviar o link de pagamento para garantir o seu horário.";
      break;
    case "new_patient":
      r = "Que bom falar com você! Me conta rapidinho o que você está precisando para eu te direcionar.";
      break;
    case "follow_up":
      r = "Oi! Passando para saber como você está desde a última consulta. Está tudo bem?";
      break;
    default:
      r = "Posso ajudar com agendamento, informações da clínica e dúvidas gerais. Como posso te ajudar?";
  }
  return r;
}
