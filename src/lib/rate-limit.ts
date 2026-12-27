import "server-only";

// Limitador de taxa em memória (janela fixa) para endpoints PÚBLICOS e sem
// autenticação (agendamento online etc.), onde não há conta para contar
// tentativas. O Ophex roda hoje como UMA instância pm2 (`next start`), então o
// estado em memória do processo é suficiente e efetivo contra rajadas/scripts;
// se um dia escalar horizontalmente, trocar por um backend compartilhado
// (Postgres/Redis). Reinício do processo zera as janelas — aceitável: só relaxa
// o limite, nunca o aperta indevidamente contra um usuário real.
//
// Sobre o login: a força-bruta DIRECIONADA a UMA conta já é contada de forma
// persistente no audit log (janela deslizante por e-mail, ver
// src/lib/actions/auth.ts) — este limitador NÃO substitui aquilo. O que ele
// cobre no login é o que o contador por conta não vê: VOLUME por IP (spray em
// muitos e-mails diferentes e, sobretudo, o custo de CPU do bcrypt disparado a
// cada tentativa, inclusive em e-mail inexistente). Os dois são complementares.

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
let lastPrune = 0;

// Remove janelas vencidas no máximo uma vez por minuto para o Map não crescer
// indefinidamente com chaves de IPs que não voltam.
function prune(now: number): void {
  if (now - lastPrune < 60_000) return;
  lastPrune = now;
  for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
}

export type RateLimitResult = { ok: boolean; retryAfterSec: number };

// Janela fixa: a 1a chamada da janela abre o balde; as seguintes incrementam até
// o limite; estourou, nega e informa em quantos segundos a janela reabre.
export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  prune(now);
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfterSec: 0 };
  }
  if (b.count >= limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - now) / 1000)) };
  }
  b.count += 1;
  return { ok: true, retryAfterSec: 0 };
}

// IP do cliente atrás do nginx: X-Real-IP é setado pelo NOSSO proxy com o peer
// real ($remote_addr) e não é forjável pelo cliente; X-Forwarded-For é só
// fallback (o cliente pode prefixar a cadeia, então pegamos o 1o salto). Sem
// cabeçalho confiável, cai num balde único "unknown" (ainda limita, de forma
// conservadora, um ambiente mal configurado).
export function clientIp(h: Headers): string {
  const real = h.get("x-real-ip")?.trim();
  if (real) return real;
  const fwd = h.get("x-forwarded-for");
  if (fwd) {
    const first = fwd.split(",")[0]?.trim();
    if (first) return first;
  }
  return "unknown";
}
