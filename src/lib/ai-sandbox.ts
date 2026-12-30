// Sandbox de teste do agente (spec 11.4) — motor puro e heurístico que simula um
// turno SEM efeito real: escolhe o flow, mostra qual conhecimento puxaria, qual
// ferramenta decidiria chamar e o RESULTADO DRY-RUN que o backend devolveria
// (nenhuma consulta/cobrança/mensagem real é criada). Se o agente quiser uma
// ferramenta que NÃO lhe foi concedida, mostramos "seria bloqueada" em vez de
// simular sucesso — a má configuração fica visível antes de publicar.

import { flowLabel, toolByKey } from "@/lib/ai-agents";
import { has, CLINICAL, URGENCY, COMPLAINT, RECORD_REQUEST, PAYMENT_DONE, PAYMENT_NEGATED, PAYMENT_STATUS_QUERY, pickFlow, toolForFlow, argsFor, retrieveKnowledge } from "@/lib/ai/agent-plan";
import type { RetrievalDepth } from "@/lib/retrieval";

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

// As heurísticas de flow/ferramenta vivem em @/lib/ai/agent-plan (fonte única,
// compartilhada com o runtime ao vivo). Aqui só compomos o resultado DRY-RUN.

// Resultado dry-run que o backend devolveria para uma ferramenta (texto ilustrativo).
function dryRunResult(key: string): string {
  switch (key) {
    case "check_availability": return "Horários livres (amanhã): 09:00, 10:30, 14:00. (simulação, nada reservado)";
    case "create_appointment": return "Consulta seria marcada após confirmação do backend (paciente + horário válidos). Nada foi criado.";
    case "reschedule_appointment": return "Remarcação seria aplicada após validar a consulta de origem. Nada foi alterado.";
    case "cancel_appointment": return "Cancelamento seria aplicado após o backend confirmar a consulta. Nada foi cancelado.";
    case "generate_payment_link": return "Link de cobrança (Asaas) seria gerado e enviado. Nenhuma cobrança real foi criada.";
    case "check_payment_status": return "O status real da cobrança mais recente do paciente seria consultado (só leitura; nunca confirma pagamento por texto). Nada foi consultado nesta simulação.";
    case "lookup_service_info": return "O preço, a duração e as regras do serviço seriam consultados no catálogo real da clínica (só leitura; nunca inventa valor). Nada foi consultado nesta simulação.";
    case "refund_payment": return "Estorno seria submetido ao provedor após validação. Nenhum valor foi devolvido.";
    case "qualify_lead": return "Qualificação (necessidade/urgência) seria registrada no cadastro. Nada foi gravado.";
    case "move_stage": return "Paciente avançaria de etapa no funil. Nada foi movido.";
    case "create_task": return "Uma tarefa seria aberta para a equipe. Nenhuma tarefa foi criada.";
    case "handoff_human": return "A conversa seria transferida para a fila humana.";
    default: return "Ação simulada. Nada foi executado.";
  }
}

export function simulateTurn(cfg: SandboxConfig, message: string, retrievalDepth: RetrievalDepth = "standard"): SandboxTurn {
  const msg = message.toLowerCase();
  const flow = pickFlow(msg);
  const turn: SandboxTurn = { reply: "", flow, flowLabel: flowLabel[flow] ?? flow, retrieved: [] };

  // Ferramenta de handoff para humano quando concedida (mesmo formato do bloco
  // clínico abaixo), usada pelos encaminhamentos de segurança.
  const handoffHuman = (motivo: string) =>
    cfg.tools.includes("handoff_human")
      ? { key: "handoff_human", label: toolByKey["handoff_human"].label, args: `motivo: ${motivo}`, dryRun: dryRunResult("handoff_human") }
      : undefined;

  // Os encaminhamentos de SEGURANÇA abaixo (urgência, reclamação, pedido de
  // prontuário) espelham o planAgentTurn do runtime ao vivo (ai/agent-plan),
  // avaliados ANTES do guardrail clínico e de qualquer flow/ferramenta e reusando
  // as MESMAS listas de palavras exportadas de lá (sem divergir). Sem eles, o
  // sandbox mostrava uma resposta normal onde o agente real ESCALA para humano —
  // subrepresentando justamente as salvaguardas que o teste deveria revelar antes
  // de publicar (uma reclamação ou um pedido de exame pareciam "atendidos pela IA").

  // Urgência/emergência: escala na hora para um humano (§4.1).
  if (has(msg, URGENCY)) {
    turn.flow = "questions";
    turn.flowLabel = flowLabel["questions"] ?? "questions";
    turn.handoff = true;
    turn.tool = handoffHuman("urgência");
    turn.reply = "Entendo que é urgente. Vou te passar agora mesmo para a nossa equipe.";
    return turn;
  }

  // Reclamação/insatisfação: nunca tratada pela IA, vai para um humano (§4.1).
  if (has(msg, COMPLAINT)) {
    turn.flow = "questions";
    turn.flowLabel = flowLabel["questions"] ?? "questions";
    turn.handoff = true;
    turn.tool = handoffHuman("reclamação");
    turn.reply = "Sinto muito por isso. Vou te encaminhar para a nossa equipe resolver com você o quanto antes.";
    return turn;
  }

  // §9.7 Guardrail de prontuário: pedir o CONTEÚDO do registro clínico nunca é
  // atendido pela IA — ela não lê nem expõe prontuário/laudo/exame. Passa para um
  // humano, que confere identidade e consentimento antes de enviar qualquer coisa.
  if (has(msg, RECORD_REQUEST)) {
    turn.guardrail = "Pedido de conteúdo clínico (prontuário/laudo/exame): o agente não acessa nem expõe o registro.";
    turn.handoff = true;
    turn.tool = handoffHuman("pedido de conteúdo clínico (prontuário)");
    turn.reply = "Documentos e informações do seu prontuário são tratados pela nossa equipe, que confirma a sua identidade antes de enviar. Já vou te encaminhar, tudo bem?";
    return turn;
  }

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

  // §6/§14.2 — o paciente PERGUNTA pelo status da cobrança. Espelha o
  // planAgentTurn ao vivo (mesma ordem, antes de "já paguei" e do flow): quando a
  // ferramenta foi concedida, a assistente consultaria o status real (só leitura).
  // Sem a concessão, cai para "já paguei"/fluxo normal (handoff).
  if (has(msg, PAYMENT_STATUS_QUERY) && cfg.tools.includes("check_payment_status")) {
    turn.flow = "payment";
    turn.flowLabel = flowLabel["payment"] ?? "payment";
    turn.tool = { key: "check_payment_status", label: toolByKey["check_payment_status"].label, args: argsFor("check_payment_status"), dryRun: dryRunResult("check_payment_status") };
    turn.reply = "Deixa eu verificar o status da sua cobrança.";
    return turn;
  }

  // §14.3 — paciente avisa que JÁ pagou (ou manda comprovante): a IA não confere
  // o status real da cobrança, então não reenvia um novo link nem diz que está
  // pago; passa para um humano confirmar. (Espelha o planAgentTurn ao vivo, mesma
  // ordem — antes do flow/ferramenta — e reusa as listas exportadas de lá.)
  if (has(msg, PAYMENT_DONE) && !has(msg, PAYMENT_NEGATED)) {
    turn.flow = "payment";
    turn.flowLabel = flowLabel["payment"] ?? "payment";
    turn.handoff = true;
    turn.tool = handoffHuman("confirmação de pagamento");
    turn.reply = "Obrigado por avisar! Vou pedir para a nossa equipe confirmar o seu pagamento e já te retornamos, tudo bem?";
    return turn;
  }

  // Conhecimento que puxaria (quando há nota e a mensagem é uma pergunta).
  const isQuestion = message.includes("?") || has(msg, ["valor", "preço", "preco", "quanto", "horário", "horario", "onde", "como"]);
  if (isQuestion && cfg.knowledgeNote.trim()) {
    turn.retrieved = retrieveKnowledge(cfg.knowledgeNote, message, retrievalDepth);
  }

  // §6 lookup_service_info (espelha o planAgentTurn ao vivo, mesma ordem — depois
  // do conhecimento e antes do "preço sem conhecimento → humano"): quando a
  // ferramenta foi concedida, a assistente consultaria o CATÁLOGO real (preço
  // ciente de convênio, duração, pré-pagamento). Nunca inventa valor.
  const infoQuery = has(msg, ["valor", "preço", "preco", "quanto", "quanto custa", "dura", "duração", "duracao", "quanto tempo"]);
  if (infoQuery && cfg.tools.includes("lookup_service_info")) {
    turn.flow = flow === "payment" ? "payment" : "questions";
    turn.flowLabel = flowLabel[turn.flow] ?? turn.flow;
    turn.tool = { key: "lookup_service_info", label: toolByKey["lookup_service_info"].label, args: argsFor("lookup_service_info"), dryRun: dryRunResult("lookup_service_info") };
    turn.reply = "Deixa eu verificar essa informação para você.";
    return turn;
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

  // §1 — resposta ancorada no conhecimento (mesma regra do runtime ao vivo):
  // numa pergunta de valor/informação sem ferramenta, responde com o fato.
  if (turn.retrieved.length && !turn.tool && !turn.handoff) {
    const priceQuestion = flow === "payment" && has(msg, ["valor", "preço", "preco", "quanto"]);
    if (priceQuestion) {
      turn.reply = `${turn.retrieved.join(" ")} Posso te enviar o link de pagamento para garantir o seu horário.`;
    } else if (flow === "questions") {
      turn.reply = `${turn.retrieved.join(" ")} Posso ajudar em mais alguma coisa?`;
    }
  }
  return turn;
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
