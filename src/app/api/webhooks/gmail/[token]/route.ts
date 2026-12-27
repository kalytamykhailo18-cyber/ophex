import { NextResponse } from "next/server";
import { resolveEmailConnection, handleEmailPayload } from "@/lib/email/inbound";
import { readJsonCapped, BodyTooLarge } from "@/lib/http-body";

// Webhook de e-mails recebidos (Fase 7 §1.2). A conta Google da clínica entrega
// os e-mails aqui (push/poll); o token da URL identifica a empresa. No sandbox o
// DEV posta o mesmo formato para exercitar o fluxo no inbox.

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const conn = await resolveEmailConnection(token);
  if (!conn) return new NextResponse("conexão desconhecida", { status: 404 });
  const url = new URL(req.url);
  const challenge = url.searchParams.get("hub.challenge");
  if (url.searchParams.get("hub.verify_token") === token) {
    return new NextResponse(challenge ?? "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new NextResponse("token inválido", { status: 403 });
}

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const conn = await resolveEmailConnection(token);
  if (!conn) return new NextResponse("conexão desconhecida", { status: 404 });

  let payload: unknown;
  try {
    payload = await readJsonCapped(req);
  } catch (e) {
    if (e instanceof BodyTooLarge) return NextResponse.json({ error: "Payload muito grande." }, { status: 413 });
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  try {
    const result = await handleEmailPayload(conn, (payload ?? {}) as never);
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Erro ao processar." }, { status: 500 });
  }
}
