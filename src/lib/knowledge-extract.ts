// Extração de texto para a base de conhecimento (spec 11.3): transforma um
// arquivo (PDF, Word, texto) ou um link em texto puro indexável. É o que faltava
// para o gestor "subir o material da clínica" de verdade, sem colar à mão.
//
// Formatos binários (PDF/DOCX) usam parsers dedicados (pdf-parse, mammoth) —
// carregados sob demanda para não pesar o bundle. HTML é limpo à mão. O fetch de
// link tem trava anti-SSRF: este código roda no servidor do cliente, então NUNCA
// pode ser levado a buscar um endereço interno (ex.: metadados da nuvem).

import { lookup } from "node:dns/promises";
import { lookup as dnsLookupCb } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

export type ExtractResult = { ok: boolean; text: string; reason?: string; title?: string };

// Teto de texto guardado por fonte (~200k chars): mantém retrieval e banco sãos.
const MAX_TEXT = 200_000;
const FETCH_TIMEOUT_MS = 10_000;
const MAX_DOWNLOAD = 3_000_000; // ~3 MB de HTML/texto por link

export function normalizeText(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_TEXT);
}

// ---- arquivos --------------------------------------------------------------

export async function extractFromFile(fileName: string, buf: Buffer): Promise<ExtractResult> {
  const ext = (fileName.split(".").pop() || "").toLowerCase();
  try {
    if (ext === "pdf") {
      const { PDFParse } = await import("pdf-parse");
      const parser = new PDFParse({ data: new Uint8Array(buf) });
      try {
        const res = await parser.getText();
        // Junta o texto PÁGINA A PÁGINA para evitar os divisores "-- N of M --"
        // que o getText() concatenado insere; cai para res.text se não houver páginas.
        const raw = res.pages?.length ? res.pages.map((p) => p.text).join("\n\n") : res.text;
        const text = normalizeText(raw || "");
        if (!text) {
          return { ok: false, text: "", reason: "Não consegui extrair texto do PDF (parece digitalizado/imagem). Envie um PDF com texto ou cole o conteúdo." };
        }
        return { ok: true, text };
      } finally {
        await parser.destroy?.();
      }
    }
    if (ext === "docx") {
      const mammoth = await import("mammoth");
      const out = await mammoth.extractRawText({ buffer: buf });
      const text = normalizeText(out.value || "");
      if (!text) return { ok: false, text: "", reason: "O documento Word está vazio ou sem texto extraível." };
      return { ok: true, text };
    }
    if (ext === "txt" || ext === "md" || ext === "csv") {
      const text = normalizeText(buf.toString("utf8"));
      if (!text) return { ok: false, text: "", reason: "O arquivo está vazio." };
      return { ok: true, text };
    }
    if (ext === "doc") {
      return { ok: false, text: "", reason: "O formato .doc antigo não é suportado. Salve como .docx ou PDF e envie de novo." };
    }
    return { ok: false, text: "", reason: "Tipo de arquivo não suportado. Aceitos: PDF, DOCX, TXT, MD, CSV." };
  } catch {
    return { ok: false, text: "", reason: "Falha ao ler o arquivo (pode estar corrompido ou protegido por senha)." };
  }
}

// ---- links -----------------------------------------------------------------

// Limpa HTML para texto legível: remove script/style/nav, tira as tags, decodifica
// as entidades comuns e condensa o espaço em branco.
export function htmlToText(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(stripTags(titleMatch[1])).trim() : undefined;
  let body = html;
  body = body.replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, " ");
  body = body.replace(/<!--[\s\S]*?-->/g, " ");
  body = body.replace(/<(head|nav|header|footer|form|aside)\b[\s\S]*?<\/\1>/gi, " ");
  // quebras em blocos para o texto não grudar tudo numa linha
  body = body.replace(/<\/(p|div|section|article|li|tr|h[1-6]|br)\s*>/gi, "\n");
  body = body.replace(/<br\s*\/?>/gi, "\n");
  const text = decodeEntities(stripTags(body));
  return { title, text: normalizeText(text) };
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, " ");
}
function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (m, d) => fromCodePointSafe(Number(d), m))
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => fromCodePointSafe(parseInt(h, 16), m));
}

// String.fromCodePoint lança RangeError para code points fora de 0..0x10FFFF.
// A extração roda sobre HTML não confiável da web: uma entidade numérica
// malformada (ex.: &#9999999999;) derrubaria htmlToText/extractFromUrl inteira.
// Fora da faixa válida, mantém o texto cru da entidade em vez de estourar.
function fromCodePointSafe(cp: number, original: string): string {
  return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : original;
}

// Extrai o IPv4 embutido num IPv6 mapeado/compatível, em QUALQUER notação:
// ::ffff:169.254.169.254 e ::169.254.169.254 (pontilhada) e também as formas HEX
// equivalentes ::ffff:a9fe:a9fe / ::a9fe:a9fe (os últimos 32 bits). Sem cobrir a
// forma hex, ::ffff:a9fe:a9fe escapava do bloqueio (slice("::ffff:") deixava
// "a9fe:a9fe", que não é IPv4) e discava os metadados da nuvem (169.254.169.254)
// por IPv4 — furo de SSRF. Devolve a string pontilhada para reusar as regras IPv4.
function embeddedV4(lower: string): string | null {
  const dotted = lower.match(/^::(?:ffff:)?(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (dotted) return dotted[1];
  const hex = lower.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
  }
  return null;
}

// Anti-SSRF: só http/https e só endereços PÚBLICOS. Resolve o host e confere cada
// IP (bloqueia loopback, redes privadas, link-local e metadados da nuvem).
function isBlockedIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const p = ip.split(".").map(Number);
    if (p[0] === 10) return true;
    if (p[0] === 127) return true;
    if (p[0] === 0) return true;
    if (p[0] === 169 && p[1] === 254) return true; // link-local + metadados da nuvem (169.254.169.254)
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
    if (p[0] >= 224) return true; // multicast/reservado
    return false;
  }
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::") return true;
  if (lower.startsWith("fe80") || lower.startsWith("fc") || lower.startsWith("fd")) return true;
  // IPv4 embutido (mapeado ::ffff: ou compatível ::), em notação pontilhada OU hex:
  // reaplica as regras IPv4 sobre o endereço extraído (bloqueia 169.254.169.254 etc.).
  const v4 = embeddedV4(lower);
  if (v4 && isIP(v4) === 4) return isBlockedIp(v4);
  return false;
}

async function assertSafeUrl(raw: string): Promise<{ ok: boolean; reason?: string }> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: "Endereço inválido." };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, reason: "Use um endereço http ou https." };
  const host = u.hostname.replace(/^\[|\]$/g, "");
  let addrs: string[];
  if (isIP(host)) addrs = [host];
  else {
    try {
      addrs = (await lookup(host, { all: true })).map((a) => a.address);
    } catch {
      return { ok: false, reason: "Não consegui resolver o endereço do site." };
    }
  }
  if (!addrs.length || addrs.some(isBlockedIp)) return { ok: false, reason: "Esse endereço não é público e não pode ser acessado." };
  return { ok: true };
}

// Revalida o IP NO MOMENTO da conexão. O assertSafeUrl acima resolve e aprova o
// host, mas o fetch resolveria o nome DE NOVO por conta própria: um DNS malicioso
// de TTL curto pode devolver um IP público na checagem e um IP interno (ex.:
// 169.254.169.254) na hora de conectar (DNS rebinding / TOCTOU). Passando este
// lookup ao http(s).request, o MESMO IP que será discado é conferido aqui; o SNI
// e a validação de certificado do TLS seguem pelo hostname, não pelo IP.
function validatingLookup(hostname: string, options: unknown, cb: (err: Error | null, address?: unknown, family?: number) => void): void {
  dnsLookupCb(hostname, options as never, (err, address, family) => {
    if (err) return cb(err);
    const addrs = Array.isArray(address) ? address.map((a) => a.address) : [String(address)];
    if (!addrs.length || addrs.some(isBlockedIp)) return cb(new Error("Endereço não público."));
    cb(null, address, family);
  });
}

type NodeFetched = { status: number; location: string | null; contentType: string; text: string };

// Busca uma URL já pré-validada usando http(s) nativo com o validatingLookup
// acima (fetch global não aceita hook de lookup e o undici não está disponível
// como módulo). NÃO segue redirecionamento (o chamador trata 3xx à mão) e corta
// o download em MAX_DOWNLOAD para não estourar memória.
function fetchViaNode(rawUrl: string): Promise<NodeFetched> {
  return new Promise((resolve, reject) => {
    let u: URL;
    try {
      u = new URL(rawUrl);
    } catch {
      return reject(new Error("bad-url"));
    }
    const mod = u.protocol === "https:" ? https : http;
    let settled = false;
    const done = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };
    const req = mod.request(
      u,
      {
        method: "GET",
        lookup: validatingLookup as never,
        headers: {
          "User-Agent": "OphexBot/1.0 (+indexacao de conhecimento)",
          Accept: "text/html,text/plain,application/xhtml+xml",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume(); // drena o corpo do redirecionamento
          return done(() => resolve({ status, location: (res.headers.location ?? null) as string | null, contentType: "", text: "" }));
        }
        const ct = String(res.headers["content-type"] ?? "").toLowerCase();
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (c: Buffer) => {
          if (size >= MAX_DOWNLOAD) return;
          size += c.length;
          chunks.push(c);
          if (size >= MAX_DOWNLOAD) req.destroy(); // para de baixar ao atingir o teto
        });
        const finish = () => done(() => resolve({ status, location: null, contentType: ct, text: Buffer.concat(chunks).toString("utf8").slice(0, MAX_DOWNLOAD) }));
        res.on("end", finish);
        res.on("close", finish);
        res.on("error", (e) => done(() => reject(e)));
      },
    );
    req.setTimeout(FETCH_TIMEOUT_MS, () => req.destroy(new Error("timeout")));
    req.on("error", (e) => done(() => reject(e)));
    req.end();
  });
}

export async function extractFromUrl(rawUrl: string): Promise<ExtractResult> {
  // Segue redirecionamentos À MÃO, revalidando cada salto (um 3xx poderia apontar
  // para um endereço interno — fechamos essa brecha).
  let url = rawUrl;
  for (let hop = 0; hop < 4; hop++) {
    const safe = await assertSafeUrl(url);
    if (!safe.ok) return { ok: false, text: "", reason: safe.reason };
    let res: NodeFetched;
    try {
      res = await fetchViaNode(url);
    } catch {
      return { ok: false, text: "", reason: "Não consegui acessar o site (tempo esgotado ou bloqueado)." };
    }

    if (res.status >= 300 && res.status < 400) {
      if (!res.location) return { ok: false, text: "", reason: "O site respondeu com um redirecionamento inválido." };
      url = new URL(res.location, url).toString();
      continue;
    }
    if (res.status < 200 || res.status >= 300) return { ok: false, text: "", reason: `O site respondeu ${res.status}.` };

    const ct = res.contentType;
    if (!/text\/html|text\/plain|application\/xhtml/.test(ct)) {
      return { ok: false, text: "", reason: "O link não é uma página de texto (ex.: PDF ou imagem). Envie como arquivo." };
    }
    const raw = res.text;
    if (/text\/plain/.test(ct)) {
      const text = normalizeText(raw);
      return text ? { ok: true, text } : { ok: false, text: "", reason: "A página está vazia." };
    }
    const { title, text } = htmlToText(raw);
    if (!text) return { ok: false, text: "", reason: "Não encontrei texto legível na página." };
    return { ok: true, text, title };
  }
  return { ok: false, text: "", reason: "O site redirecionou demais." };
}
