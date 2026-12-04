import "server-only";

// Camada de IA agnóstica de provedor. Lê a chave do ambiente e usa, por padrão,
// um modelo barato (decisão de custo pedida pelo cliente). Trocar de provedor ou
// de modelo é só configuração, sem mexer no código dos módulos.
const KEY = process.env.MEDFLOW_AI_KEY || process.env.OPENAI_API_KEY || "";
const BASE = process.env.MEDFLOW_AI_BASE || "https://api.openai.com/v1";
const CHAT_MODEL = process.env.MEDFLOW_AI_MODEL || "gpt-4o-mini";
const STT_MODEL = process.env.MEDFLOW_STT_MODEL || "whisper-1";

export class AiNotConfigured extends Error {
  constructor() {
    super("AI_NOT_CONFIGURED");
    this.name = "AiNotConfigured";
  }
}

export function aiConfigured(): boolean {
  return KEY.length > 0;
}

export function aiModelName(): string {
  return CHAT_MODEL;
}

type Msg = { role: "system" | "user" | "assistant"; content: string };

export async function chat(messages: Msg[], opts: { maxTokens?: number } = {}): Promise<string> {
  if (!KEY) throw new AiNotConfigured();
  const res = await fetch(`${BASE}/chat/completions`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: CHAT_MODEL,
      messages,
      temperature: 0.3,
      max_tokens: opts.maxTokens ?? 500,
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`AI_ERROR ${res.status} ${t.slice(0, 200)}`);
  }
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content?.trim() ?? "";
}

export async function transcribe(audio: Buffer, filename = "audio.webm"): Promise<string> {
  if (!KEY) throw new AiNotConfigured();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)]), filename);
  form.append("model", STT_MODEL);
  form.append("language", "pt");
  const res = await fetch(`${BASE}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}` },
    body: form,
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`STT_ERROR ${res.status} ${t.slice(0, 200)}`);
  }
  const data = (await res.json()) as { text?: string };
  return data.text?.trim() ?? "";
}

// Extrai um JSON de uma resposta do modelo, tolerante a texto ao redor.
export function parseJsonLoose<T>(s: string): T | null {
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    return JSON.parse(m[0]) as T;
  } catch {
    return null;
  }
}
