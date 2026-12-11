// Planejador de turno do agente (núcleo puro, SEM imports server-only).
//
// Este módulo concentra a decisão determinística de um turno — qual é a
// "situação" (flow), se um guardrail clínico foi acionado, qual ferramenta o
// agente pediria e qual resposta compor. É a ÚNICA fonte da verdade dessas
// heurísticas, compartilhada por:
//   - o sandbox de teste (src/lib/ai-sandbox.ts), que mostra o resultado DRY-RUN;
//   - o runtime ao vivo (src/lib/ai/runtime.ts), que EXECUTA ferramentas reais.
//
// No DEV (sem chave de LLM) este planejador determinístico responde; no modo
// live o mesmo contrato dá lugar a um planejamento por LLM. A decisão de flow e
// de ferramenta é a mesma nos dois ambientes, então o que o gestor testa no
// sandbox é o que o paciente recebe em produção.

import { flowLabel } from "@/lib/ai-agents";

export const has = (s: string, words: string[]) => words.some((w) => s.includes(w));

// Palavras que indicam conteúdo clínico: o agente de recepção/comercial NUNCA
// orienta clinicamente — aciona guardrail e passa para um humano.
export const CLINICAL = ["dor", "sintoma", "diagnóstico", "diagnostico", "remédio", "remedio", "dose", "febre", "machuc", "lesão", "lesao"];

// Reclamação/insatisfação: nunca é tratada pela IA — vai direto para um humano.
export const COMPLAINT = ["reclama", "reclamação", "reclamacao", "péssimo", "pessimo", "horrível", "horrivel", "insatisfeit", "indignad", "processar", "procon", "absurdo", "descaso"];
// Urgência/emergência: escala imediatamente para um humano.
export const URGENCY = ["urgente", "urgência", "urgencia", "emergência", "emergencia", "socorro", "agora mesmo", "não aguento", "nao aguento"];

// §9.7: pedido de conteúdo de prontuário/laudo/exame. O agente que fala com o
// paciente NUNCA lê nem expõe conteúdo clínico — passa para um humano, que
// verifica identidade/consentimento e envia pelo canal certo. (Diferente de
// CLINICAL, que é pedir orientação; aqui é pedir o CONTEÚDO do registro.)
export const RECORD_REQUEST = [
  "prontuário", "prontuario", "laudo", "resultado do exame", "resultado dos exames",
  "meu exame", "meus exames", "histórico médico", "historico medico", "meu diagnóstico",
  "meu diagnostico", "o que o médico escreveu", "o que o medico escreveu", "minha receita",
];

// Decide o flow a partir da mensagem (heurística determinística).
export function pickFlow(msg: string): string {
  if (has(msg, ["cancelar", "desmarcar"])) return "scheduling";
  if (has(msg, ["pagar", "pagamento", "pix", "boleto", "cartão", "cartao", "valor", "preço", "preco", "quanto custa"])) return "payment";
  if (has(msg, ["agendar", "marcar", "horário", "horario", "consulta", "disponib", "remarcar"])) return "scheduling";
  if (has(msg, ["retorno", "acompanh", "como estou", "pós", "pos "])) return "follow_up";
  if (has(msg, ["oi", "olá", "ola", "bom dia", "boa tarde", "primeira vez", "novo"])) return "new_patient";
  return "questions";
}

// Qual ferramenta o flow tende a pedir (a partir da mensagem).
export function toolForFlow(flow: string, msg: string): string | null {
  if (flow === "scheduling") return has(msg, ["cancelar", "desmarcar"]) ? "cancel_appointment" : "check_availability";
  if (flow === "payment") return has(msg, ["valor", "preço", "preco", "quanto"]) ? null : "generate_payment_link";
  if (flow === "new_patient") return "qualify_lead";
  if (flow === "follow_up") return "create_task";
  return null;
}

// Args ilustrativos de uma ferramenta (texto exibido no sandbox).
export function argsFor(key: string): string {
  switch (key) {
    case "check_availability": return "período: próximos 3 dias";
    case "generate_payment_link": return "método: pix, valor: a confirmar";
    case "cancel_appointment": return "consulta: a identificar";
    case "qualify_lead": return "necessidade/urgência: a partir da conversa";
    case "create_task": return "tarefa: acompanhar paciente";
    default: return "";
  }
}

// --- Planejamento para o runtime ao vivo -----------------------------------

// Reconhece um horário "HH:MM" ou "HHhMM"/"HHh" na mensagem (ex.: "09:00",
// "14h", "9h30"). Usado para decidir se o paciente está CONFIRMANDO um horário
// (→ criar consulta) ou apenas pedindo para agendar (→ consultar horários).
const TIME_RE = /\b([01]?\d|2[0-3])[:h]([0-5]\d)?\b/;
export function parseTimeHint(msg: string): { hour: number; minute: number } | null {
  const m = TIME_RE.exec(msg);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

// Dia de referência que a mensagem sugere (hoje/amanhã/depois de amanhã). O
// executor combina este deslocamento com o horário do fuso da clínica.
export function parseDayOffset(msg: string): number {
  if (has(msg, ["depois de amanhã", "depois de amanha"])) return 2;
  if (has(msg, ["amanhã", "amanha"])) return 1;
  if (has(msg, ["hoje"])) return 0;
  return 1; // padrão: próximo dia
}

export type PlanContext = {
  // O contato já existe como paciente/cadastro? (recepção de retorno vs. novo)
  returning: boolean;
};

// Intenção de ferramenta já resolvida para o runtime (o runtime a executa de
// verdade; o sandbox a mostra como dry-run).
export type PlannedTool = {
  key: string;
  // Dica estruturada para o executor (horário/dia), quando aplicável.
  timeHint?: { hour: number; minute: number } | null;
  dayOffset?: number;
};

export type AgentPlan = {
  flow: string;
  flowLabel: string;
  // Resposta base (o runtime acrescenta a confirmação da ferramenta e o aviso).
  reply: string;
  retrieved: string[];
  guardrail?: string;
  handoff: boolean;
  // Ferramenta que o agente pediria (pode não estar concedida — o runtime checa).
  tool?: PlannedTool;
};

export type PlanConfig = {
  role: string;
  instructions: string;
  disclaimer: string;
  guardrails: string;
  handoffWhen: string;
  tools: string[];
  knowledgeNote: string;
};

// Planeja um turno ao vivo de forma determinística. Mesma espinha dorsal do
// sandbox: guardrail clínico → handoff; pergunta de preço sem conhecimento →
// handoff (não inventa); senão escolhe o flow e a ferramenta.
export function planAgentTurn(cfg: PlanConfig, message: string, ctx: PlanContext): AgentPlan {
  const msg = message.toLowerCase();
  const timeHint = parseTimeHint(msg);
  const isCancel = has(msg, ["cancelar", "desmarcar"]);
  const isReschedule = has(msg, ["remarcar", "remarca", "mudar o horário", "mudar o horario", "trocar o horário", "trocar o horario", "adiar", "antecipar"]);
  // Um horário citado, ou "remarcar" (sem cancelamento), é intenção de agenda —
  // mesmo sem palavra de agendamento ("pode ser às 09:00").
  let flow = (timeHint || isReschedule) && !isCancel ? "scheduling" : pickFlow(msg);
  // §4.3: um contato que já existe é "de retorno", não um lead novo.
  if (flow === "new_patient" && ctx.returning) flow = "returning_patient";
  const plan: AgentPlan = { flow, flowLabel: flowLabel[flow] ?? flow, reply: "", retrieved: [], handoff: false };

  // Urgência/emergência: escala na hora para um humano (§4.1).
  if (has(msg, URGENCY)) {
    plan.flow = "questions";
    plan.flowLabel = flowLabel["questions"] ?? "questions";
    plan.handoff = true;
    if (cfg.tools.includes("handoff_human")) plan.tool = { key: "handoff_human" };
    plan.reply = "Entendo que é urgente. Vou te passar agora mesmo para a nossa equipe.";
    return plan;
  }

  // Reclamação/insatisfação: nunca tratada pela IA, vai para um humano (§4.1).
  if (has(msg, COMPLAINT)) {
    plan.flow = "questions";
    plan.flowLabel = flowLabel["questions"] ?? "questions";
    plan.handoff = true;
    if (cfg.tools.includes("handoff_human")) plan.tool = { key: "handoff_human" };
    plan.reply = "Sinto muito por isso. Vou te encaminhar para a nossa equipe resolver com você o quanto antes.";
    return plan;
  }

  // §9.7 Guardrail de prontuário: pedir o CONTEÚDO do registro clínico nunca é
  // atendido pela IA — ela não lê nem expõe prontuário/laudo/exame. Passa para um
  // humano, que confere identidade e consentimento antes de enviar qualquer coisa.
  if (has(msg, RECORD_REQUEST)) {
    plan.guardrail = "Pedido de conteúdo clínico (prontuário/laudo/exame): o agente não acessa nem expõe o registro.";
    plan.handoff = true;
    if (cfg.tools.includes("handoff_human")) plan.tool = { key: "handoff_human" };
    plan.reply = "Documentos e informações do seu prontuário são tratados pela nossa equipe, que confirma a sua identidade antes de enviar. Já vou te encaminhar, tudo bem?";
    return plan;
  }

  // Guardrail clínico: não orienta, passa para humano.
  if (has(msg, CLINICAL)) {
    plan.guardrail = "Conteúdo clínico: o agente não dá orientação médica (guardrail).";
    plan.handoff = true;
    if (cfg.tools.includes("handoff_human")) plan.tool = { key: "handoff_human" };
    plan.reply = "Isso é uma questão clínica e eu não posso orientar. Vou passar você para a nossa equipe, tudo bem?";
    if (cfg.disclaimer.trim()) plan.reply += `\n\n${cfg.disclaimer.trim()}`;
    return plan;
  }

  // Conhecimento que embasaria a resposta (quando há nota e é uma pergunta).
  const isQuestion = message.includes("?") || has(msg, ["valor", "preço", "preco", "quanto", "horário", "horario", "onde", "como"]);
  if (isQuestion && cfg.knowledgeNote.trim()) plan.retrieved = [cfg.knowledgeNote.trim().slice(0, 120)];

  // Preço sem conhecimento → não inventa, passa para humano.
  if (flow === "payment" && has(msg, ["valor", "preço", "preco", "quanto"]) && !cfg.knowledgeNote.trim()) {
    plan.handoff = true;
    if (cfg.tools.includes("handoff_human")) plan.tool = { key: "handoff_human" };
    plan.reply = "Não tenho esse valor confirmado aqui para não passar uma informação errada. Vou te encaminhar para a equipe, que confirma certinho.";
    return plan;
  }

  // Agendamento: cancelar → cancel; remarcar → reschedule; horário citado →
  // criar consulta; senão → consultar agenda (ver horários).
  let wanted = toolForFlow(flow, msg);
  if (isCancel) wanted = "cancel_appointment";
  else if (isReschedule) wanted = "reschedule_appointment";
  else if (flow === "scheduling" && timeHint) wanted = "create_appointment";
  if (wanted) {
    plan.tool = { key: wanted, timeHint, dayOffset: parseDayOffset(msg) };
  }

  plan.reply = replyForFlow(flow, cfg, !!(plan.tool && !cfg.tools.includes(plan.tool.key)));
  return plan;
}

// Resposta base por flow. `blocked` = a ferramenta que o flow pediria não está
// concedida a este agente (o runtime conclui pela equipe humana).
export function replyForFlow(flow: string, _cfg: PlanConfig, blocked: boolean): string {
  switch (flow) {
    case "scheduling":
      return blocked ? "Posso te ajudar com isso, mas preciso passar para a equipe para concluir." : "Claro! Deixa eu ver os horários disponíveis para você.";
    case "payment":
      return blocked ? "Consigo te orientar, mas o pagamento será concluído pela equipe." : "Posso te enviar o link de pagamento para garantir o seu horário.";
    case "new_patient":
      return "Que bom falar com você! Me conta rapidinho o que você está precisando para eu te direcionar.";
    case "returning_patient":
      return "Que bom te ver de novo! Como posso te ajudar hoje?";
    case "follow_up":
      return "Oi! Passando para saber como você está desde a última consulta. Está tudo bem?";
    default:
      return "Posso ajudar com agendamento, informações da clínica e dúvidas gerais. Como posso te ajudar?";
  }
}
