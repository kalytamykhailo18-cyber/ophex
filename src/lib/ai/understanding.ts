// Fase 8 §1 — Camada de COMPREENSÃO do agente (NLU).
//
// Transforma a mensagem livre do paciente numa interpretação ESTRUTURADA
// (intenção + contexto + entidades + confiança) que o planejador consome, no
// lugar de uma única varredura de palavra-chave. É o passo que leva o agente
// "além das palavras fixas" pedido pela Fase 8.
//
// Duas realizações atrás da MESMA interface (ver nlu-provider.ts):
//   - determinística (este arquivo): roda sem chave externa — é o caminho do
//     sandbox e o fallback seguro; e
//   - por modelo (produção): um provedor de linguagem decide a intenção quando
//     há credenciais, mas as ENTIDADES sensíveis (horário, dia) seguem sempre
//     extraídas aqui, de forma exata, para não arriscar dinheiro nem agenda.
//
// Núcleo PURO (sem imports server-only): compartilhável por runtime e sandbox e
// testável de forma determinística.

import { parseTimeHint, parseDayOffset } from "@/lib/ai/agent-plan";

// Normaliza para comparação: minúsculas e sem acento, para que "horário",
// "horario" e "HORÁRIO" casem igual (o paciente escreve como quiser).
export function normalizePt(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

const hasAny = (n: string, words: readonly string[]) => words.some((w) => n.includes(w));
const countAny = (n: string, words: readonly string[]) => words.reduce((acc, w) => acc + (n.includes(w) ? 1 : 0), 0);

// Sinais por intenção, já SEM acento (a mensagem também é normalizada). São um
// superconjunto das listas usadas no planejador determinístico, então o que
// casava antes continua casando, e passa a casar também o que vem com acento.
const SIG = {
  cancel: ["cancelar", "desmarcar"],
  reschedule: ["remarcar", "remarca", "mudar o horario", "trocar o horario", "adiar", "antecipar"],
  payment: ["pagar", "pagamento", "pix", "boleto", "cartao", "valor", "preco", "quanto custa", "quanto fica", "quanto e"],
  price: ["valor", "preco", "quanto"],
  scheduling: ["agendar", "marcar", "horario", "consulta", "disponib", "remarcar", "agenda", "marcacao"],
  follow_up: ["retorno", "acompanh", "como estou", "pos ", "pos-"],
  greet_new: ["oi", "ola", "bom dia", "boa tarde", "boa noite", "primeira vez", "novo", "nova aqui"],
  urgency: ["urgente", "urgencia", "emergencia", "socorro", "agora mesmo", "nao aguento", "nao consigo esperar"],
  complaint: ["reclama", "reclamacao", "pessimo", "horrivel", "insatisfeit", "indignad", "processar", "procon", "absurdo", "descaso"],
  clinical: ["dor", "sintoma", "diagnostico", "remedio", "dose", "febre", "machuc", "lesao", "inflamad"],
  record: ["prontuario", "laudo", "resultado do exame", "resultado dos exames", "meu exame", "meus exames", "historico medico", "meu diagnostico", "o que o medico escreveu", "minha receita"],
  affirm: ["sim", "pode ser", "confirmo", "isso mesmo", "isso", "perfeito", "fechado", "combinado", "ok", "claro", "beleza", "aceito", "quero sim"],
} as const;

export type AgentIntent =
  | "scheduling"
  | "payment"
  | "cancel"
  | "reschedule"
  | "follow_up"
  | "new_patient"
  | "returning_patient"
  | "questions"
  | "complaint"
  | "urgency"
  | "record_request"
  | "clinical";

export type InterpEntities = {
  timeHint: { hour: number; minute: number } | null;
  dayOffset: number | null;
  serviceMention: string | null;
  affirmation: boolean;
};

export type Interpretation = {
  // Intenção de topo e o FLOW que o planejador usa (mapeados abaixo). O flow é o
  // flow "pré-guardrail": o planejador ainda aplica urgência/reclamação/clínico
  // com precedência, usando os próprios sinais.
  intent: AgentIntent;
  flow: string;
  confidence: number;
  entities: InterpEntities;
  // Sinais que dispararam (transparência/monitoramento) e intenções alternativas.
  signals: string[];
  alternatives: { intent: AgentIntent; score: number }[];
  source: "deterministic" | "model";
};

export type UnderstandingContext = {
  returning: boolean;
  // Flow do último turno do agente nesta conversa (memória curta), para resolver
  // respostas curtas como "pode ser" / "isso mesmo" depois de uma oferta.
  lastFlow?: string | null;
  // Nomes de serviços ativos da clínica, para reconhecer uma menção de serviço.
  serviceNames?: string[];
};

// Mapeia a intenção de topo para o flow que o planejador conhece.
function flowForIntent(intent: AgentIntent, returning: boolean): string {
  switch (intent) {
    case "cancel":
    case "reschedule":
    case "scheduling":
      return "scheduling";
    case "payment":
      return "payment";
    case "follow_up":
      return "follow_up";
    case "new_patient":
      return returning ? "returning_patient" : "new_patient";
    case "returning_patient":
      return "returning_patient";
    default:
      return "questions";
  }
}

// Compreensão determinística: pontua as intenções por sinais e contexto, extrai
// entidades e devolve a interpretação. Reproduz a decisão de flow do planejador
// determinístico (compatível com o comportamento atual) e ACRESCENTA contexto
// (resposta curta depois de uma oferta) e confiança.
export function interpretDeterministic(message: string, ctx: UnderstandingContext): Interpretation {
  const n = normalizePt(message);

  const timeHint = parseTimeHint(message.toLowerCase());
  const dayOffset = hasAny(n, ["hoje", "amanha", "depois de amanha"]) ? parseDayOffset(n) : null;
  const affirmation = hasAny(n, SIG.affirm);
  const serviceMention = (ctx.serviceNames ?? []).find((name) => name.trim().length >= 3 && n.includes(normalizePt(name)))?.trim() ?? null;

  // Pontuação por intenção (quantos sinais distintos casaram), com os mesmos
  // critérios de prioridade do planejador determinístico.
  const scores: Record<string, number> = {
    cancel: countAny(n, SIG.cancel),
    reschedule: countAny(n, SIG.reschedule),
    payment: countAny(n, SIG.payment),
    scheduling: countAny(n, SIG.scheduling),
    follow_up: countAny(n, SIG.follow_up),
    greet_new: countAny(n, SIG.greet_new),
    urgency: countAny(n, SIG.urgency),
    complaint: countAny(n, SIG.complaint),
    clinical: countAny(n, SIG.clinical),
    record: countAny(n, SIG.record),
  };

  // Um horário citado, ou "remarcar"/"adiar" (sem cancelar), é intenção de
  // agenda mesmo sem a palavra "agendar" ("pode ser as 09:00").
  const isCancel = scores.cancel > 0;
  const isReschedule = scores.reschedule > 0 && !isCancel;
  if ((timeHint || isReschedule) && !isCancel) scores.scheduling += 1;

  // Resolve a intenção de topo (não-guardrail) na ordem do planejador:
  // cancelar → pagamento → agenda → retorno → saudação/novo → dúvidas.
  let intent: AgentIntent;
  if (isCancel) intent = "cancel";
  else if (isReschedule) intent = "reschedule";
  else if (scores.payment > 0) intent = "payment";
  else if (scores.scheduling > 0) intent = "scheduling";
  else if (scores.follow_up > 0) intent = "follow_up";
  else if (scores.greet_new > 0) intent = "new_patient";
  else intent = "questions";

  // CONTEXTO (além das palavras fixas): uma resposta curta de confirmação, sem
  // intenção própria, dá continuidade ao assunto do último turno do agente.
  // Ex.: a IA ofereceu horários e o paciente responde "isso mesmo" / "pode ser".
  if (intent === "questions" && affirmation && ctx.lastFlow) {
    if (ctx.lastFlow === "scheduling") intent = "scheduling";
    else if (ctx.lastFlow === "payment") intent = "payment";
    else if (ctx.lastFlow === "follow_up") intent = "follow_up";
  }

  const flow = flowForIntent(intent, ctx.returning);

  // Confiança: cresce com a força do sinal; baixa quando caiu em "dúvidas" sem
  // nenhum sinal (fallthrough). Informativa (não altera a ação por si só).
  const topScore = intent === "cancel" ? scores.cancel : intent === "reschedule" ? scores.reschedule : (scores[intent === "new_patient" ? "greet_new" : intent] ?? 0);
  let confidence: number;
  if (intent === "questions" && topScore === 0) confidence = message.trim().endsWith("?") ? 0.5 : 0.35;
  else confidence = Math.min(0.95, 0.55 + 0.15 * topScore + (timeHint ? 0.1 : 0) + (serviceMention ? 0.05 : 0));

  const alternatives = Object.entries(scores)
    .filter(([k, v]) => v > 0 && k !== (intent === "new_patient" ? "greet_new" : intent))
    .map(([k, v]) => ({ intent: (k === "greet_new" ? "new_patient" : k) as AgentIntent, score: v }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const signals = Object.entries(scores)
    .filter(([, v]) => v > 0)
    .map(([k]) => k);
  if (timeHint) signals.push("time");
  if (affirmation) signals.push("affirm");
  if (serviceMention) signals.push("service");

  return {
    intent,
    flow,
    confidence: Number(confidence.toFixed(2)),
    entities: { timeHint, dayOffset, serviceMention, affirmation },
    signals,
    alternatives,
    source: "deterministic",
  };
}
