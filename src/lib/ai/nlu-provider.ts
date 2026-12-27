import "server-only";

// Fase 8 §1 — Seleção do provedor de COMPREENSÃO, atrás de uma interface única
// (a mesma ideia da camada de roteamento de modelos, §10.1): o chamador pede uma
// interpretação e não sabe de qual provedor ela veio.
//
//   - No DEV e sem credenciais → provedor DETERMINÍSTICO (understanding.ts).
//     É o caminho do sandbox e o fallback seguro.
//   - Com credenciais e AI_NLU_PROVIDER ativo → provedor por MODELO: um modelo
//     de linguagem decide a INTENÇÃO; as ENTIDADES sensíveis (horário/dia) seguem
//     sempre determinísticas, para a marcação e a cobrança nunca dependerem de
//     um palpite. Qualquer erro cai de volta no determinístico, sem derrubar o
//     atendimento.

import {
  interpretDeterministic,
  type Interpretation,
  type UnderstandingContext,
  type AgentIntent,
} from "@/lib/ai/understanding";
import { fetchWithTimeout } from "@/lib/fetch-timeout";

// A classificação de intenção roda no caminho do webhook de entrada (mensagem do
// paciente → resposta da assistente). Sem timeout, um provedor lento prenderia o
// handler; qualquer falha/abort cai de volta no determinístico no chamador.
const NLU_TIMEOUT_MS = Number(process.env.AI_NLU_TIMEOUT_MS) || 15_000;

export type Nlu = {
  name: string;
  interpret(message: string, ctx: UnderstandingContext): Promise<Interpretation>;
};

export const deterministicNlu: Nlu = {
  name: "deterministic",
  async interpret(message, ctx) {
    return interpretDeterministic(message, ctx);
  },
};

const VALID_INTENTS: AgentIntent[] = [
  "scheduling",
  "payment",
  "cancel",
  "reschedule",
  "follow_up",
  "new_patient",
  "returning_patient",
  "questions",
  "complaint",
  "urgency",
  "record_request",
  "clinical",
];

// Provedor por modelo. Só existe quando há credencial e a configuração pede.
// Mesmo nesse modo, começa pela base determinística (entidades exatas + fallback
// garantido) e sobrepõe apenas a intenção quando o modelo responde com confiança.
function buildModelNlu(): Nlu | null {
  const provider = (process.env.AI_NLU_PROVIDER || "").trim().toLowerCase();
  if (!provider || provider === "deterministic" || provider === "off") return null;
  const openaiKey = process.env.OPENAI_API_KEY;
  const googleKey = process.env.GOOGLE_API_KEY;
  if (provider === "openai" && !openaiKey) return null;
  if (provider === "google" && !googleKey) return null;
  if (provider !== "openai" && provider !== "google") return null;

  return {
    name: `model:${provider}`,
    async interpret(message, ctx) {
      // Base determinística: entidades (horário/dia/serviço) e um fallback pronto.
      const base = interpretDeterministic(message, ctx);
      try {
        const intent = await classifyWithModel(provider, { message, ctx });
        if (intent && VALID_INTENTS.includes(intent)) {
          const flowBase = interpretDeterministic(message, { ...ctx }); // reaproveita o mapeamento intent→flow
          // Recompõe o flow a partir da intenção do modelo, preservando a lógica
          // de retorno (paciente que já existe).
          const flow = mapIntentToFlow(intent, ctx.returning, flowBase.flow);
          return { ...base, intent, flow, confidence: Math.max(base.confidence, 0.8), source: "model" };
        }
      } catch {
        // silencioso: cai no determinístico (o atendimento nunca para por isso)
      }
      return base;
    },
  };
}

function mapIntentToFlow(intent: AgentIntent, returning: boolean, _fallback: string): string {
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

// Chamada real ao provedor pedindo SÓ a classificação da intenção, em JSON. Não
// é exercitada no DEV (sem credencial); em produção, qualquer falha volta ao
// determinístico no chamador acima.
async function classifyWithModel(
  provider: "openai" | "google",
  input: { message: string; ctx: UnderstandingContext },
): Promise<AgentIntent | null> {
  const sys =
    "Você classifica a intenção da mensagem de um paciente para uma clínica. " +
    "Responda APENAS com um JSON {\"intent\":\"...\"} escolhendo uma destas intenções: " +
    VALID_INTENTS.join(", ") +
    ". Considere o contexto do último assunto quando a mensagem for curta.";
  const user = JSON.stringify({ message: input.message, lastFlow: input.ctx.lastFlow ?? null, returning: input.ctx.returning });

  if (provider === "openai") {
    const res = await fetchWithTimeout("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({
        model: process.env.AI_NLU_MODEL || "gpt-4o-mini",
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: sys },
          { role: "user", content: user },
        ],
      }),
    }, NLU_TIMEOUT_MS, "Provedor de IA");
    if (!res.ok) return null;
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    return parseIntent(data.choices?.[0]?.message?.content);
  }

  // google (Gemini)
  const model = process.env.AI_NLU_MODEL || "gemini-flash-latest";
  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GOOGLE_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sys }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        // Classificação é tarefa simples: desliga o "pensamento" (thinkingBudget: 0)
        // para reduzir custo e latência por mensagem (validado sem perda de acerto).
        generationConfig: { temperature: 0, responseMimeType: "application/json", thinkingConfig: { thinkingBudget: 0 } },
      }),
    },
    NLU_TIMEOUT_MS,
    "Provedor de IA",
  );
  if (!res.ok) return null;
  const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
  return parseIntent(data.candidates?.[0]?.content?.parts?.[0]?.text);
}

function parseIntent(content: string | undefined): AgentIntent | null {
  if (!content) return null;
  try {
    const obj = JSON.parse(content) as { intent?: string };
    const i = (obj.intent || "").trim() as AgentIntent;
    return VALID_INTENTS.includes(i) ? i : null;
  } catch {
    return null;
  }
}

// Interface única: devolve o provedor de compreensão em vigor.
export function resolveNlu(): Nlu {
  return buildModelNlu() ?? deterministicNlu;
}
