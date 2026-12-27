import { NextResponse } from "next/server";
import { resolveCalendarConnection, handleCalendarPayload } from "@/lib/calendar/sync";
import { readJsonCapped, BodyTooLarge } from "@/lib/http-body";

// Webhook da agenda do Google (Fase 7 §1.4): eventos ocupados do profissional
// chegam aqui (push/poll) e viram bloqueios no Ophex. O token da URL identifica a
// empresa. No DEV o mesmo formato é postado para exercitar a sincronização.

export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const conn = await resolveCalendarConnection(token);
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
  const conn = await resolveCalendarConnection(token);
  if (!conn) return new NextResponse("conexão desconhecida", { status: 404 });

  let payload: unknown;
  try {
    payload = await readJsonCapped(req);
  } catch (e) {
    if (e instanceof BodyTooLarge) return NextResponse.json({ error: "Payload muito grande." }, { status: 413 });
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  try {
    const result = await handleCalendarPayload(conn, (payload ?? {}) as never);
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Erro ao processar." }, { status: 500 });
  }
}
