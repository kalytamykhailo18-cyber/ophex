import { NextResponse } from "next/server";
import { runEngineTick } from "@/lib/automation/engine";
import { timingSafeEqualStr } from "@/lib/meta-signature";

/**
 * Fase 5 — endpoint de "tick" do motor de automação. Um cron do sistema (ou do
 * pm2) chama este endpoint a cada minuto; ele enfileira o que venceu e processa
 * os trabalhos pendentes (lembretes etc.). Autenticado por um token secreto no
 * cabeçalho `x-cron-token` ou na query `?token=` (como o cron não tem sessão).
 *
 * Para exercitar o tempo de ponta a ponta nos testes, aceita `?now=<ISO>` e usa
 * esse instante como "agora" — só é honrado com o token válido (DEV).
 */

export const dynamic = "force-dynamic";

const DEV_FALLBACK_TOKEN = "dev-automation-cron-000000000001";
const CRON_TOKEN = process.env.AUTOMATION_CRON_TOKEN || DEV_FALLBACK_TOKEN;

async function handle(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const token = req.headers.get("x-cron-token") || url.searchParams.get("token") || "";
  // Comparação em tempo constante do segredo do cron (mesmo padrão do token de
  // acesso do webhook Asaas e da assinatura Meta): um `!==` nu curto-circuita no
  // 1o byte divergente e vaza, byte a byte, o tempo de comparação. O token é o
  // segredo que autentica QUEM dispara o motor (lembretes/campanhas/sequências) e
  // honra um "now" arbitrário em DEV, então sua verificação segue a mesma
  // disciplina de comparação de segredo do resto do projeto.
  if (!timingSafeEqualStr(token, CRON_TOKEN)) return new NextResponse("não autorizado", { status: 401 });

  const nowParam = url.searchParams.get("now");
  let now = new Date();
  if (nowParam) {
    const parsed = new Date(nowParam);
    if (!Number.isNaN(parsed.getTime())) now = parsed;
  }

  try {
    const result = await runEngineTick(now);
    return NextResponse.json({ ok: true, now: now.toISOString(), ...result }, { status: 200 });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Erro no tick." }, { status: 500 });
  }
}

export async function POST(req: Request) {
  return handle(req);
}
// GET permite acionar por um cron simples (curl) e inspecionar no navegador DEV.
export async function GET(req: Request) {
  return handle(req);
}
