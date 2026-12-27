import { NextResponse } from "next/server";
import { resolveInstagramConnection, handleInstagramPayload } from "@/lib/instagram/inbound";
import { readTextCapped, parseJson, BodyTooLarge } from "@/lib/http-body";
import { verifyMetaSignature, metaAppSecret } from "@/lib/meta-signature";

// Webhook de mensagens do Instagram Direct (Fase 7 §1.1). A Meta chama este
// endpoint a cada DM; o token na URL (não adivinhável, emitido ao conectar)
// identifica a empresa. No sandbox o DEV posta o mesmo formato para exercitar o
// fluxo de ponta a ponta no inbox.

export const dynamic = "force-dynamic";

// Verificação (handshake): a Meta faz um GET com hub.verify_token. O próprio
// token da URL já autentica a empresa, então ecoamos o challenge quando confere.
export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const conn = await resolveInstagramConnection(token);
  if (!conn) return new NextResponse("conexão desconhecida", { status: 404 });
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const verify = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  if (mode === "subscribe" && verify && verify === token) {
    return new NextResponse(challenge ?? "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new NextResponse("token inválido", { status: 403 });
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const conn = await resolveInstagramConnection(token);
  if (!conn) return new NextResponse("conexão desconhecida", { status: 404 });

  // Lê o corpo CRU (com teto) ANTES do parse: a assinatura da Meta é calculada
  // sobre os bytes exatos recebidos.
  let raw: string;
  try {
    raw = await readTextCapped(req);
  } catch (e) {
    if (e instanceof BodyTooLarge) return NextResponse.json({ error: "Payload muito grande." }, { status: 413 });
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }

  // Live: o Instagram Direct usa o mesmo app Meta do WhatsApp, logo assina com
  // X-Hub-Signature-256 (HMAC-SHA256 do corpo com o App Secret). Quando a conexão
  // está em modo live E o App Secret está configurado (META_APP_SECRET, com
  // WHATSAPP_APP_SECRET aceito por compat), exigimos uma assinatura válida — sem
  // isso, quem souber a URL (token da conexão) poderia forjar DMs de entrada. Não
  // regride nada: sandbox (DEV) e live-sem-segredo-configurado seguem aceitando pelo
  // token, como antes; configurar o segredo liga a proteção da entrada de produção.
  const appSecret = metaAppSecret();
  if (conn.mode === "live" && appSecret) {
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
    const result = await handleInstagramPayload(conn, (payload ?? {}) as never);
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Erro ao processar." }, { status: 500 });
  }
}
