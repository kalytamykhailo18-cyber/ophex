import { NextResponse } from "next/server";
import { resolveWebhookChannel, verifyHandshake, handleWebhookPayload } from "@/lib/whatsapp/inbound";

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

  // Live: a Meta assina com X-Hub-Signature-256 (app secret). O número real só
  // passa a valer com esse segredo configurado; por ora o live não é exercitado
  // no DEV. Sandbox aceita a carga pelo channelId (UUID não adivinhável).
  let payload: unknown;
  try {
    payload = await req.json();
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
