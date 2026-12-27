import { NextResponse } from "next/server";
import { resolveWebhookCompany, handleAsaasEvent } from "@/lib/asaas/inbound";
import { readJsonCapped, BodyTooLarge } from "@/lib/http-body";
import { timingSafeEqualStr } from "@/lib/meta-signature";

// Webhook do Asaas por inquilino (Fase 4 §3). O Asaas chama este endpoint a cada
// evento de cobrança; o token na URL diz de qual clínica é (UUID não adivinhável).
// No sandbox, o DEV posta o mesmo formato aqui para exercitar o fluxo ponta a
// ponta — o pagamento confirmado libera a consulta pendente automaticamente.

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const company = await resolveWebhookCompany(token);
  if (!company) return new NextResponse("integração desconhecida", { status: 404 });

  // Live: o Asaas envia o token de autenticação configurado no webhook no cabeçalho
  // `asaas-access-token`. Quando a integração está em modo live E o token está
  // configurado (ASAAS_WEBHOOK_TOKEN), exigimos que ele confira — sem isso, quem
  // descobrir a URL (UUID do token na rota) poderia FORJAR um PAYMENT_RECEIVED com
  // uma referência externa conhecida e quitar uma cobrança + confirmar a consulta
  // vinculada SEM pagamento real. Mesmo gate seguro do Meta (INC406/407): não
  // regride nada — sandbox (DEV) e live-sem-token-configurado seguem aceitando pelo
  // UUID da rota; configurar o token liga a proteção da entrada de produção.
  const accessToken = process.env.ASAAS_WEBHOOK_TOKEN || "";
  if (company.mode === "live" && accessToken) {
    if (!timingSafeEqualStr(req.headers.get("asaas-access-token"), accessToken)) {
      return NextResponse.json({ error: "Autenticação do webhook inválida." }, { status: 401 });
    }
  }

  let payload: unknown;
  try {
    payload = await readJsonCapped(req);
  } catch (e) {
    if (e instanceof BodyTooLarge) return NextResponse.json({ error: "Payload muito grande." }, { status: 413 });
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
