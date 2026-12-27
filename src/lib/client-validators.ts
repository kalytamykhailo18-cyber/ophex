// Pure, dependency-free validators safe to import from client components.
// Server actions keep their own authoritative checks; these mirror them so the
// user gets inline feedback (§136) before the round-trip.

export function onlyDigits(s: string): string {
  return s.replace(/\D/g, "");
}

/** Brazilian CPF checksum (mirrors isValidCPF in actions/patients.ts). */
export function isValidCPF(raw: string): boolean {
  const d = onlyDigits(raw);
  if (!/^\d{11}$/.test(d)) return false;
  if (/^(\d)\1{10}$/.test(d)) return false;
  const calc = (len: number) => {
    let sum = 0;
    for (let i = 0; i < len; i++) sum += Number(d[i]) * (len + 1 - i);
    const r = (sum * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}

/** Lenient e-mail shape check — the server does the authoritative validation. */
export function looksLikeEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim());
}

/**
 * Brazilian phone: accepts 10-13 digits (DDD + number, optionally country code).
 * Returns null when valid, else a message. Pass `optional` to allow empty.
 */
export function phoneError(value: string, { optional = true, label = "telefone" } = {}): string | null {
  const raw = value.trim();
  if (!raw) return optional ? null : `Informe o ${label}.`;
  const digits = onlyDigits(raw);
  if (digits.length < 10) return "Telefone incompleto. Inclua DDD e número.";
  if (digits.length > 13) return "Número de telefone longo demais.";
  return null;
}
