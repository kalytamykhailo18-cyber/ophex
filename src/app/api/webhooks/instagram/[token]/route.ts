import { NextResponse } from "next/server";
import { resolveInstagramConnection, handleInstagramPayload } from "@/lib/instagram/inbound";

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

  let payload: unknown;
  try {
    payload = await req.json();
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
