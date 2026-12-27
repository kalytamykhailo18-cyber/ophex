import { NextResponse } from "next/server";
import { resolveWebhookChannel, verifyHandshake, handleWebhookPayload } from "@/lib/whatsapp/inbound";
import { readTextCapped, parseJson, BodyTooLarge } from "@/lib/http-body";
import { verifyMetaSignature, metaAppSecret } from "@/lib/meta-signature";

// Webhook da WhatsApp Cloud API por canal. A Meta chama este endpoint para cada
// número; o channelId na URL diz qual é. No modo sandbox, o DEV posta o mesmo
// formato aqui para exercitar o fluxo de ponta a ponta.

export const dynamic = "force-dynamic";

// Verificação (handshake) do webhook: a Meta faz um GET com hub.verify_token.
export async function GET(req: Request, { params }: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await params;
  const channel = await resolveWebhookChannel(channelId);
  if (!channel) return new NextResponse("canal desconhecido", { status: 404 });

  const url = new URL(req.url);
  const challenge = verifyHandshake(
    channel,
    url.searchParams.get("hub.mode"),
    url.searchParams.get("hub.verify_token"),
    url.searchParams.get("hub.challenge"),
  );
  if (challenge === null) return new NextResponse("token inválido", { status: 403 });
  return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
}

// Entrada de mensagens e recibos de entrega.
export async function POST(req: Request, { params }: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await params;
  const channel = await resolveWebhookChannel(channelId);
  if (!channel) return new NextResponse("canal desconhecido", { status: 404 });

  // Lê o corpo CRU (com teto) ANTES do parse: a assinatura da Meta é calculada
  // sobre os bytes exatos recebidos.
  let raw: string;
  try {
    raw = await readTextCapped(req);
  } catch (e) {
    if (e instanceof BodyTooLarge) return NextResponse.json({ error: "Payload muito grande." }, { status: 413 });
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }

  // Live: a Meta assina com X-Hub-Signature-256 (HMAC-SHA256 do corpo com o App
  // Secret). Quando o canal está em modo live E o App Secret está configurado
  // (META_APP_SECRET, com WHATSAPP_APP_SECRET aceito por compat), exigimos uma
  // assinatura válida — sem isso, quem souber a URL (UUID do canal) poderia forjar
  // mensagens de entrada. Não regride nada: sandbox (DEV) e live-sem-segredo-
  // configurado seguem aceitando pelo UUID, como antes; configurar o segredo liga a
  // proteção da entrada de produção.
  const appSecret = metaAppSecret();
  if (channel.mode === "live" && appSecret) {
    const sig = req.headers.get("x-hub-signature-256");
    if (!verifyMetaSignature(raw, sig, appSecret)) {
      return NextResponse.json({ error: "Assinatura inválida." }, { status: 401 });
    }
  }

  let payload: unknown;
  try {
    payload = parseJson(raw);
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  try {
    const result = await handleWebhookPayload(channel, (payload ?? {}) as never);
    // A Meta espera 200 rápido; devolvemos o que foi processado (útil no DEV).
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Erro ao processar." }, { status: 500 });
  }
}
