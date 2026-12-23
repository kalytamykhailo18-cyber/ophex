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
import type { Interpretation } from "@/lib/ai/understanding";

export const has = (s: string, words: string[]) => words.some((w) => s.includes(w));

// Normaliza (minúsculas, sem acento) para comparar tokens do conhecimento.
const normLocal = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const RETRIEVE_STOP = new Set(["a", "o", "as", "os", "de", "da", "do", "e", "que", "um", "uma", "para", "pra", "com", "por", "qual", "quais", "quanto", "quando", "onde", "como", "sobre", "meu", "minha"]);

// §1 — Recuperação ANCORADA no conhecimento: quebra a nota do agente em fatos e
// devolve o(s) mais relevante(s) à mensagem (sobreposição de termos). Nunca
// inventa: só devolve trechos que já estão no conhecimento. Sem casar nada,
// devolve o primeiro fato (melhor do que uma resposta genérica).
export function retrieveKnowledge(note: string, message: string, max = 2): string[] {
  const facts = note
    .split(/\n|(?<=[.;!?])\s+/)
    .map((f) => f.trim())
    .filter((f) => f.length >= 3);
  if (!facts.length) return [];
  const qtokens = new Set(
    normLocal(message)
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !RETRIEVE_STOP.has(t)),
  );
  const scored = facts.map((f) => {
    const ft = normLocal(f).split(/[^a-z0-9]+/).filter(Boolean);
    return { f, score: ft.reduce((acc, t) => acc + (qtokens.has(t) ? 1 : 0), 0) };
  });
  scored.sort((a, b) => b.score - a.score);
  const top = scored.filter((s) => s.score > 0).slice(0, max).map((s) => s.f);
  return top.length ? top : [facts[0]];
}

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

// §1 — reconhece um pedido EXPLÍCITO de desconto com percentual (ex.: "tem
// desconto? pode dar 30%?"). Só dispara quando a palavra desconto/abatimento
// aparece junto de um número, para não confundir com qualquer "%" na conversa.
// Devolve 0 quando não há pedido claro. O teto é conferido pelo executor.
export function parseDiscountPct(msg: string): number {
  if (!has(msg, ["desconto", "abatimento", "abater", "descontar"])) return 0;
  const m = msg.match(/(\d{1,3})\s*%/) ?? msg.match(/(\d{1,3})\s*por\s*cento/);
  if (!m) return 0;
  const pct = parseInt(m[1], 10);
  return Number.isFinite(pct) && pct > 0 ? Math.min(pct, 100) : 0;
}

export type PlanContext = {
  // O contato já existe como paciente/cadastro? (recepção de retorno vs. novo)
  returning: boolean;
  // Flow do último turno do agente nesta conversa (memória curta), para dar
  // continuidade a uma resposta curta de confirmação (Fase 8 §1).
  lastFlow?: string | null;
};

// Intenção de ferramenta já resolvida para o runtime (o runtime a executa de
// verdade; o sandbox a mostra como dry-run).
export type PlannedTool = {
  key: string;
  // Dica estruturada para o executor (horário/dia), quando aplicável.
  timeHint?: { hour: number; minute: number } | null;
  dayOffset?: number;
  // Serviço mencionado pelo paciente (reconhecido pela compreensão), para o
  // executor resolver preço e regra de pré-pagamento (Fase 8 §2/§3).
  serviceHint?: string | null;
  // Desconto (%) que o agente quer aplicar nesta cobrança (Fase 8 §1). O
  // executor confere contra o teto do agente: acima do teto, barra e encaminha.
  // O planejador determinístico não define desconto (fica 0); vem do caminho por
  // modelo/fluxo de venda quando houver negociação.
  discountPct?: number;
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
  // Teto de desconto do agente (0–100%); 0 = sem desconto. Carregado do snapshot.
  discountCeilingPct?: number;
};

// Planeja um turno ao vivo de forma determinística. Mesma espinha dorsal do
// sandbox: guardrail clínico → handoff; pergunta de preço sem conhecimento →
// handoff (não inventa); senão escolhe o flow e a ferramenta.
// `interp` (opcional) é a compreensão da camada de NLU (Fase 8 §1). Quando
// fornecida — é o caso do runtime ao vivo — ela resolve a intenção/flow e as
// entidades (horário/dia), inclusive com contexto do último turno. Quando
// ausente — é o caso do sandbox/fallback — o planejador decide de forma
// determinística exatamente como antes (retrocompatível).
export function planAgentTurn(cfg: PlanConfig, message: string, ctx: PlanContext, interp?: Interpretation): AgentPlan {
  const msg = message.toLowerCase();
  const timeHint = interp?.entities.timeHint ?? parseTimeHint(msg);
  const isCancel = interp?.intent === "cancel" || has(msg, ["cancelar", "desmarcar"]);
  const isReschedule = interp?.intent === "reschedule" || has(msg, ["remarcar", "remarca", "mudar o horário", "mudar o horario", "trocar o horário", "trocar o horario", "adiar", "antecipar"]);
  // Um horário citado, ou "remarcar" (sem cancelamento), é intenção de agenda —
  // mesmo sem palavra de agendamento ("pode ser às 09:00"). Com NLU, o flow já
  // vem resolvido (inclusive o contexto de resposta curta).
  let flow = interp?.flow ?? ((timeHint || isReschedule) && !isCancel ? "scheduling" : pickFlow(msg));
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
  if (isQuestion && cfg.knowledgeNote.trim()) plan.retrieved = retrieveKnowledge(cfg.knowledgeNote, message);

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
    plan.tool = { key: wanted, timeHint, dayOffset: interp?.entities.dayOffset ?? parseDayOffset(msg), serviceHint: interp?.entities.serviceMention ?? null };
    // §1 — se o paciente pede um desconto explícito, o planejador repassa o
    // percentual à ferramenta de cobrança; QUEM decide se pode é o executor, que
    // confere o teto do agente (acima do teto: barra e encaminha a um humano).
    if (wanted === "generate_payment_link" || wanted === "create_appointment") {
      const d = parseDiscountPct(msg);
      if (d > 0) plan.tool.discountPct = d;
    }
  }

  plan.reply = replyForFlow(flow, cfg, !!(plan.tool && !cfg.tools.includes(plan.tool.key)));

  // §1 — resposta ANCORADA no conhecimento: numa pergunta de valor/informação
  // (sem ferramenta a executar), o agente responde com o fato recuperado, em vez
  // da linha genérica. Nunca inventa: só usa o que está no conhecimento.
  if (plan.retrieved.length && !plan.tool && !plan.handoff) {
    const priceQuestion = flow === "payment" && has(msg, ["valor", "preço", "preco", "quanto"]);
    if (priceQuestion) {
      plan.reply = `${plan.retrieved.join(" ")} Posso te enviar o link de pagamento para garantir o seu horário.`;
    } else if (flow === "questions") {
      plan.reply = `${plan.retrieved.join(" ")} Posso ajudar em mais alguma coisa?`;
    }
  }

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
