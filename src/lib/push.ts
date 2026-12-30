// §13 (cross-cutting): entrega de notificações Web Push no celular/desktop.
//
// Feito à mão (sem a lib `web-push`), com o crypto nativo do Node 20:
//   - VAPID (RFC 8292): JWT ES256 assinado com a chave privada do servidor.
//   - Criptografia da mensagem (RFC 8291 + content-encoding aes128gcm RFC 8188):
//     ECDH P-256 efêmero + HKDF-SHA256 + AES-128-GCM, um único registro.
//
// Honestidade de entrega (mesmo padrão de EMAIL_DELIVERY_ENABLED em notifications.ts):
// sem par de chaves VAPID no ambiente, pushDeliveryEnabled() é false e nada é
// "enviado". A UI de inscrição não deve se oferecer quando o push não está ligado,
// para não prometer um aviso que não chega.

import crypto from "node:crypto";

export type WebPushKeys = { p256dh: string; auth: string };
export type WebPushTarget = { endpoint: string; keys: WebPushKeys };
export type WebPushResult =
  | { ok: true; status: number }
  | { ok: false; status: number; gone: boolean; error: string };

// ---- base64url ----
function b64urlToBuf(s: string): Buffer {
  return Buffer.from(s, "base64url");
}
function bufToB64url(b: Buffer | Uint8Array): string {
  return Buffer.from(b).toString("base64url");
}

// ---- configuração VAPID (chaves do servidor, não do cliente) ----
export function vapidKeys(): { publicKey: string; privateKey: string; subject: string } | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:suporte@ophex.app";
  return { publicKey, privateKey, subject };
}

// Fonte única: o push só está ativo quando há par de chaves VAPID provisionado.
export function pushDeliveryEnabled(): boolean {
  return vapidKeys() !== null;
}

// Chave pública VAPID para o cliente (applicationServerKey no subscribe()).
export function vapidPublicKey(): string | null {
  return vapidKeys()?.publicKey ?? null;
}

// Gera um par de chaves VAPID novo (uso único de provisionamento, não em runtime).
export function generateVapidKeys(): { publicKey: string; privateKey: string } {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: bufToB64url(ecdh.getPublicKey()), // ponto não comprimido, 65 bytes
    privateKey: bufToB64url(ecdh.getPrivateKey()), // 32 bytes
  };
}

// ---- JWT VAPID (RFC 8292), assinatura ES256 (r||s cru) ----
function vapidPrivateKeyObject(publicKeyB64: string, privateKeyB64: string): crypto.KeyObject {
  const pub = b64urlToBuf(publicKeyB64); // 65 bytes: 0x04 || X(32) || Y(32)
  const priv = b64urlToBuf(privateKeyB64); // 32 bytes
  const jwk: crypto.JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: bufToB64url(pub.subarray(1, 33)),
    y: bufToB64url(pub.subarray(33, 65)),
    d: bufToB64url(priv),
  };
  return crypto.createPrivateKey({ key: jwk, format: "jwk" });
}

function buildVapidAuthHeader(audience: string): string {
  const cfg = vapidKeys();
  if (!cfg) throw new Error("vapid_not_configured");
  const header = { typ: "JWT", alg: "ES256" };
  const payload = {
    aud: audience,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60, // <= 24h
    sub: cfg.subject,
  };
  const signingInput =
    bufToB64url(Buffer.from(JSON.stringify(header))) +
    "." +
    bufToB64url(Buffer.from(JSON.stringify(payload)));
  const key = vapidPrivateKeyObject(cfg.publicKey, cfg.privateKey);
  // dsaEncoding ieee-p1363 => assinatura r||s crua (64 bytes), o que o JWT exige.
  const sig = crypto.sign("sha256", Buffer.from(signingInput), {
    key,
    dsaEncoding: "ieee-p1363",
  });
  const jwt = signingInput + "." + bufToB64url(sig);
  return `vapid t=${jwt}, k=${cfg.publicKey}`;
}

// ---- criptografia aes128gcm (RFC 8291 / RFC 8188) ----
function hkdf(ikm: Buffer, salt: Buffer, info: Buffer, length: number): Buffer {
  return Buffer.from(crypto.hkdfSync("sha256", ikm, salt, info, length));
}

function encryptPayload(payload: Buffer, target: WebPushTarget): Buffer {
  const uaPublic = b64urlToBuf(target.keys.p256dh); // 65 bytes
  const authSecret = b64urlToBuf(target.keys.auth); // 16 bytes

  // Par ECDH efêmero do servidor de aplicação.
  const asEcdh = crypto.createECDH("prime256v1");
  asEcdh.generateKeys();
  const asPublic = asEcdh.getPublicKey(); // 65 bytes
  const sharedSecret = asEcdh.computeSecret(uaPublic); // 32 bytes

  // ikm = HKDF(ecdh, salt=auth, info="WebPush: info\0" || ua_pub || as_pub)
  const keyInfo = Buffer.concat([
    Buffer.from("WebPush: info\0"),
    uaPublic,
    asPublic,
  ]);
  const ikm = hkdf(sharedSecret, authSecret, keyInfo, 32);

  // Cabeçalho aes128gcm: derivar CEK e NONCE a partir de um salt aleatório.
  const salt = crypto.randomBytes(16);
  const cek = hkdf(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);

  // Um único registro: plaintext || 0x02 (delimitador de último registro).
  const recordSize = 4096;
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([
    cipher.update(Buffer.concat([payload, Buffer.from([0x02])])),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();

  // Cabeçalho do corpo: salt(16) || rs(4) || idlen(1) || keyid(as_pub,65)
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(recordSize, 0);
  const idlen = Buffer.from([asPublic.length]);
  return Buffer.concat([salt, rs, idlen, asPublic, body, tag]);
}

// Envia um push a um endpoint. Resultado discriminado; `gone` indica inscrição
// expirada (404/410) para que o chamador remova a linha da tabela.
export async function sendWebPush(
  target: WebPushTarget,
  payload: unknown,
  opts?: { ttlSeconds?: number },
): Promise<WebPushResult> {
  if (!pushDeliveryEnabled()) {
    return { ok: false, status: 0, gone: false, error: "push_disabled" };
  }
  let url: URL;
  try {
    url = new URL(target.endpoint);
  } catch {
    return { ok: false, status: 0, gone: true, error: "bad_endpoint" };
  }
  const audience = `${url.protocol}//${url.host}`;
  const bodyBytes = encryptPayload(
    Buffer.from(JSON.stringify(payload)),
    target,
  );
  try {
    const res = await fetch(target.endpoint, {
      method: "POST",
      headers: {
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(opts?.ttlSeconds ?? 60 * 60 * 24),
        Authorization: buildVapidAuthHeader(audience),
      },
      body: Uint8Array.from(bodyBytes),
    });
    if (res.ok) return { ok: true, status: res.status };
    const gone = res.status === 404 || res.status === 410;
    const text = await res.text().catch(() => "");
    return { ok: false, status: res.status, gone, error: text.slice(0, 200) || `http_${res.status}` };
  } catch (e) {
    return { ok: false, status: 0, gone: false, error: e instanceof Error ? e.message : "network" };
  }
}
