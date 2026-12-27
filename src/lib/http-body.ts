// Leitura de corpo de requisição com TETO de tamanho. Os webhooks (Asaas, Meta,
// Google) são endpoints expostos na internet e os route handlers do App Router
// NÃO têm limite de corpo por padrão: um req.json() lê o corpo inteiro em
// memória. Se a URL do webhook vazar (logs, proxy), alguém poderia POSTar um
// corpo gigante e pressionar a memória do servidor. Este leitor corta no teto
// tanto pelo content-length (barato) quanto pela contagem real de bytes do
// stream (o header pode faltar ou mentir).

export class BodyTooLarge extends Error {
  constructor() {
    super("Corpo da requisição acima do limite.");
    this.name = "BodyTooLarge";
  }
}

// Lê o corpo como texto, abortando assim que passar de maxBytes. Exportado para
// quem precisa do corpo CRU (ex.: verificar a assinatura HMAC de um webhook, que é
// calculada sobre os bytes exatos recebidos, antes do parse de JSON).
export async function readTextCapped(req: Request, maxBytes = 1_000_000): Promise<string> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new BodyTooLarge();

  if (!req.body) {
    const t = await req.text();
    if (Buffer.byteLength(t, "utf8") > maxBytes) throw new BodyTooLarge();
    return t;
  }

  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLarge();
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Faz o parse do corpo JSON com teto (1 MB por padrão, folgado para payloads de
// webhook que são de alguns KB). Lança BodyTooLarge se estourar o teto e
// SyntaxError (de JSON.parse) se o conteúdo não for JSON válido.
export async function readJsonCapped(req: Request, maxBytes = 1_000_000): Promise<unknown> {
  const text = await readTextCapped(req, maxBytes);
  return JSON.parse(text);
}

// Faz o parse de um corpo cru já lido (quando o chamador precisou do texto antes,
// p.ex. para verificar a assinatura). Lança SyntaxError se não for JSON válido.
export function parseJson(text: string): unknown {
  return JSON.parse(text);
}
