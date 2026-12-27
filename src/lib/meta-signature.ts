import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

// Verificação da assinatura dos webhooks da Meta (WhatsApp Cloud API / Instagram).
// A Meta assina o corpo CRU de cada POST com HMAC-SHA256 usando o App Secret e
// envia o resultado no cabeçalho `X-Hub-Signature-256: sha256=<hex>`. Verificar a
// assinatura garante que a carga veio mesmo da Meta — sem isso, quem descobrir a
// URL do webhook (UUID do canal) poderia forjar mensagens de entrada (disparando
// a assistente, criando leads, etc.). Puro, sem banco: recebe o segredo do chamador.
// App Secret do app Meta (um só para WhatsApp Cloud API e Instagram Direct).
// META_APP_SECRET é o nome canônico; WHATSAPP_APP_SECRET é aceito por compat.
export function metaAppSecret(): string {
  return process.env.META_APP_SECRET || process.env.WHATSAPP_APP_SECRET || "";
}

export function verifyMetaSignature(rawBody: string, header: string | null | undefined, appSecret: string): boolean {
  if (!header || !appSecret) return false;
  // Formato esperado: "sha256=<hex>". Também aceita o hex puro por tolerância.
  const sent = header.startsWith("sha256=") ? header.slice("sha256=".length) : header;
  if (!/^[0-9a-f]+$/i.test(sent)) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  // Comparação em tempo constante: evita um canal lateral de tempo byte a byte.
  // timingSafeEqual exige buffers do mesmo tamanho, então compara os hex como bytes.
  const a = Buffer.from(sent.toLowerCase(), "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

// Comparação de strings em tempo constante (para tokens de autenticação de
// webhook, como o cabeçalho `asaas-access-token`). Evita o canal lateral de tempo
// byte a byte de um `===`. O tamanho vaza (buffers de tamanhos diferentes saem
// cedo), o que é aceitável para um token opaco.
export function timingSafeEqualStr(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}
