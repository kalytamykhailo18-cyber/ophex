import { NextResponse } from "next/server";
import { resolveWebhookCompany, handleAsaasEvent } from "@/lib/asaas/inbound";

// Webhook do Asaas por inquilino (Fase 4 §3). O Asaas chama este endpoint a cada
// evento de cobrança; o token na URL diz de qual clínica é (UUID não adivinhável).
// No sandbox, o DEV posta o mesmo formato aqui para exercitar o fluxo ponta a
// ponta — o pagamento confirmado libera a consulta pendente automaticamente.

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const company = await resolveWebhookCompany(token);
  if (!company) return new NextResponse("integração desconhecida", { status: 404 });

  let payload: unknown;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  try {
    const result = await handleAsaasEvent(company, (payload ?? {}) as never);
    // O Asaas espera 200 rápido; devolvemos o que foi processado (útil no DEV).
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Erro ao processar." }, { status: 500 });
  }
}
