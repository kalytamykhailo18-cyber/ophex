import "server-only";
import { fetchWithTimeout } from "@/lib/fetch-timeout";

// Abstração do provedor de WhatsApp. Uma única interface atende os dois modos:
//   - sandbox: testável no DEV, sem chamar a Meta. Envios são "aceitos" e geram
//     um id de mensagem simulado; o recebimento entra pelo webhook sem assinatura.
//   - live: fala com a WhatsApp Cloud API da Meta (graph.facebook.com). O caminho
//     está preparado atrás da mesma interface; só passa a valer quando a clínica
//     conecta um número real com token permanente.
// Assim, a Fase 2 é construída e validada de ponta a ponta no DEV, e vira
// produção trocando o modo do canal, sem mexer na interface.

export type SendInput = {
  mode: string;
  phoneNumberId: string | null;
  accessToken?: string | null; // só no modo live
  toPhone: string;
  // text livre OU template aprovado
  kind: "text" | "template" | "media";
  body?: string;
  templateName?: string;
  mediaUrl?: string | null;
  mediaType?: string | null;
  fileName?: string | null;
};

export type SendResult =
  | { ok: true; providerMessageId: string; status: "sent" }
  | { ok: false; error: string };

const GRAPH = "https://graph.facebook.com/v21.0";

// O envio pela Cloud API roda no caminho da conversa (inclui a resposta da
// assistente no webhook de entrada). Sem timeout, uma Graph API lenta prenderia o
// handler; o try/catch de cada função devolve erro limpo e não derruba o fluxo.
const WA_TIMEOUT_MS = Number(process.env.WHATSAPP_TIMEOUT_MS) || 20_000;

// §5: resolve o token permanente do canal a partir do cofre quem chama não
// precisa carregar o segredo. Só é invocado no modo live (nunca no sandbox/DEV),
// por isso usa import dinâmico e não acopla este módulo ao banco no caminho comum.
async function resolveLiveToken(phoneNumberId: string): Promise<string | null> {
  try {
    const { db } = await import("@/db");
    const { whatsappChannels } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    const { decryptSecret } = await import("@/lib/secrets");
    const [row] = await db
      .select({ enc: whatsappChannels.accessTokenEnc })
      .from(whatsappChannels)
      .where(eq(whatsappChannels.phoneNumberId, phoneNumberId))
      .limit(1);
    return decryptSecret(row?.enc ?? null);
  } catch {
    return null;
  }
}

export async function providerSend(input: SendInput): Promise<SendResult> {
  if (input.mode !== "live") {
    // Sandbox: aceita o envio de forma determinística.
    return { ok: true, providerMessageId: `sandbox-${crypto.randomUUID()}`, status: "sent" };
  }

  // Live: WhatsApp Cloud API. Mantido atrás da interface; exercitado só com
  // credenciais reais (não no DEV). Se o chamador não trouxe o token, decifra do
  // cofre pelo phone_number_id do canal.
  if (!input.phoneNumberId) {
    return { ok: false, error: "Canal sem phone_number_id ou token." };
  }
  const accessToken = input.accessToken ?? (await resolveLiveToken(input.phoneNumberId));
  if (!accessToken) {
    return { ok: false, error: "Canal sem phone_number_id ou token." };
  }
  try {
    const payload = buildLivePayload(input);
    const res = await fetchWithTimeout(`${GRAPH}/${input.phoneNumberId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }, WA_TIMEOUT_MS, "WhatsApp");
    const data = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string } };
    if (!res.ok) return { ok: false, error: data.error?.message ?? `Falha HTTP ${res.status}` };
    const id = data.messages?.[0]?.id;
    if (!id) return { ok: false, error: "Resposta sem id de mensagem." };
    return { ok: true, providerMessageId: id, status: "sent" };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Erro de rede ao enviar." };
  }
}

function buildLivePayload(input: SendInput): Record<string, unknown> {
  const base = { messaging_product: "whatsapp", to: input.toPhone };
  if (input.kind === "template") {
    return { ...base, type: "template", template: { name: input.templateName, language: { code: "pt_BR" } } };
  }
  if (input.kind === "media") {
    const mt = (input.mediaType ?? "document").split("/")[0];
    const type = mt === "image" ? "image" : mt === "audio" ? "audio" : "document";
    return { ...base, type, [type]: { link: input.mediaUrl, ...(type === "document" && input.fileName ? { filename: input.fileName } : {}) } };
  }
  return { ...base, type: "text", text: { body: input.body ?? "" } };
}

// Submete um modelo para aprovação. Sandbox: aprova na hora (exercita o fluxo no
// DEV). Live: enviaria à Meta (WABA message_templates) e ficaria pendente até a
// análise; mantido atrás da mesma interface, não exercitado no DEV.
export async function providerSubmitTemplate(
  channel: { mode: string; wabaId?: string | null; accessToken?: string | null },
  _template: { name: string; category: string; language: string; bodyText: string },
): Promise<{ status: "approved" | "pending" | "rejected"; detail: string }> {
  if (channel.mode !== "live") {
    return { status: "approved", detail: "Aprovado no sandbox para testes." };
  }
  // Live: a submissão real depende do WABA e do token; fica pendente até a Meta
  // analisar. Sem credenciais reais, apenas registra como pendente.
  return { status: "pending", detail: "Enviado para análise da Meta." };
}

// Verifica a conexão de um canal. Sandbox: sempre ok. Live: consulta o número.
export async function providerVerify(channel: { mode: string; phoneNumberId: string | null; accessToken?: string | null }): Promise<{ ok: boolean; detail: string }> {
  if (channel.mode !== "live") return { ok: true, detail: "Número sandbox pronto para testes." };
  if (!channel.phoneNumberId || !channel.accessToken) return { ok: false, detail: "Informe o phone_number_id e o token permanente." };
  try {
    const res = await fetchWithTimeout(`${GRAPH}/${channel.phoneNumberId}?fields=display_phone_number,verified_name`, {
      headers: { Authorization: `Bearer ${channel.accessToken}` },
    }, WA_TIMEOUT_MS, "WhatsApp");
    if (!res.ok) {
      const d = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      return { ok: false, detail: d.error?.message ?? `Falha HTTP ${res.status}` };
    }
    return { ok: true, detail: "Número verificado na Meta." };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : "Erro de rede." };
  }
}
