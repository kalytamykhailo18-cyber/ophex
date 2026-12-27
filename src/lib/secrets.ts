import "server-only";

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual } from "crypto";

/**
 * Fase 8 §5 — Cofre de segredos recuperáveis.
 *
 * Até aqui as credenciais de integração eram guardadas só como hash (bcrypt):
 * ótimo para "ainda tenho o mesmo segredo?", inútil para "ligue no provedor em meu
 * nome", porque o hash é de mão única e não volta a texto. Resultado: o caminho
 * live (Asaas, WhatsApp, etc.) existia escrito mas nunca recebia a chave real — ia
 * para o provedor o literal "stored" e tomaria 401. Para a entrada em produção ser
 * de fato uma troca de configuração (a sessão assistida com o cliente), a chave que
 * ele fornece precisa poder ser REPRODUZIDA no servidor na hora da chamada.
 *
 * Este cofre cifra o segredo em repouso com AES-256-GCM (autenticado) e devolve o
 * texto em claro só no servidor, no momento da chamada ao provedor. A chave-mestra
 * vem de OPHEX_SECRET_KEY (produção) ou é derivada do SESSION_SECRET já existente
 * (dev), por HKDF com rótulo próprio — domínio separado do cookie de sessão. O
 * texto em claro nunca é exibido de volta ao usuário; o último-4 e o estado é que
 * aparecem na tela, como antes.
 */

const MAGIC = "v1";
const KEY_LEN = 32; // AES-256
const IV_LEN = 12; // GCM padrão

let cachedKey: Buffer | null = null;
let cachedKeySource: string | null = null;

function rawMasterSecret(): { secret: string; source: string } | null {
  const dedicated = (process.env.OPHEX_SECRET_KEY || "").trim();
  if (dedicated) return { secret: dedicated, source: "OPHEX_SECRET_KEY" };
  const session = (process.env.SESSION_SECRET || "").trim();
  if (session) return { secret: session, source: "SESSION_SECRET" };
  return null;
}

// Deriva a chave AES de 32 bytes do segredo-mestra por HKDF-SHA256, com um rótulo
// que isola o domínio "cofre de integrações" de qualquer outro uso do mesmo
// segredo (ex.: assinatura do cookie de sessão).
function masterKey(): Buffer | null {
  const raw = rawMasterSecret();
  if (!raw) return null;
  if (cachedKey && cachedKeySource === raw.source + ":" + raw.secret) return cachedKey;
  const ikm = Buffer.from(raw.secret, "utf8");
  const salt = Buffer.from("ophex.integration-secrets.v1", "utf8");
  const info = Buffer.from("aes-256-gcm", "utf8");
  const derived = Buffer.from(hkdfSync("sha256", ikm, salt, info, KEY_LEN));
  cachedKey = derived;
  cachedKeySource = raw.source + ":" + raw.secret;
  return derived;
}

// Há uma chave-mestra configurada? (Se não, o modo live não pode guardar/usar
// segredos reais — o sandbox segue funcionando sem cofre.)
export function secretVaultReady(): boolean {
  return masterKey() !== null;
}

// Cifra um segredo para repouso. Devolve `v1.<iv>.<tag>.<ct>` (base64url), ou null
// se não há chave-mestra configurada (o chamador então não grava texto cifrado).
export function encryptSecret(plaintext: string): string | null {
  const key = masterKey();
  if (!key) return null;
  const value = String(plaintext ?? "");
  if (!value) return null;
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [MAGIC, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

// Decifra um blob gerado por encryptSecret. Devolve null em qualquer problema
// (sem chave, formato inválido, tag adulterada): o chamador trata como "sem chave"
// e o caminho live falha com uma mensagem clara, nunca com um segredo errado.
export function decryptSecret(blob: string | null | undefined): string | null {
  const key = masterKey();
  if (!key || !blob) return null;
  const parts = String(blob).split(".");
  if (parts.length !== 4 || parts[0] !== MAGIC) return null;
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ct = Buffer.from(parts[3], "base64url");
    if (iv.length !== IV_LEN) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const out = Buffer.concat([decipher.update(ct), decipher.final()]);
    return out.toString("utf8");
  } catch {
    return null;
  }
}

// Compara um candidato com o segredo guardado, sem vazar tempo. Usado quando se
// quer confirmar que o usuário reenviou a MESMA chave (evita regravar à toa).
export function secretMatches(blob: string | null | undefined, candidate: string): boolean {
  const current = decryptSecret(blob);
  if (current === null) return false;
  const a = Buffer.from(current, "utf8");
  const b = Buffer.from(String(candidate ?? ""), "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
