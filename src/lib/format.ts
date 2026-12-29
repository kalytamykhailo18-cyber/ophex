export function brl(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

// Converte um valor digitado em centavos, tolerante a formato BR e US. Antes
// havia DOIS parsers divergentes: um trocava só a vírgula por ponto (quebrava
// "1.234,56" → R$ 1,23) e outro removia TODOS os pontos (quebrava "1234.56"
// decimal → 100x). Aqui a regra é única: o ÚLTIMO separador (',' ou '.') é o
// decimal; o outro é separador de milhar e sai. Ponto sozinho com 1–2 dígitos
// depois é decimal (centavos); com 3+ é milhar. Símbolos/espaços (R$) são
// descartados. Retorna NaN quando não há número — o chamador valida > 0.
export function parseAmountCents(raw: string): number {
  let s = String(raw ?? "").trim().replace(/[^\d.,]/g, "");
  if (!s) return NaN;
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let decimalSep = "";
  if (lastComma >= 0 && lastDot >= 0) decimalSep = lastComma > lastDot ? "," : ".";
  else if (lastComma >= 0) decimalSep = ",";
  else if (lastDot >= 0) decimalSep = s.length - lastDot - 1 <= 2 ? "." : "";
  if (decimalSep) {
    const thousandSep = decimalSep === "," ? "." : ",";
    s = s.split(thousandSep).join("").replace(decimalSep, ".");
  } else {
    s = s.replace(/[.,]/g, "");
  }
  return Math.round(parseFloat(s) * 100);
}

export function timeAgo(d: Date): string {
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return "agora";
  if (mins < 60) return `${mins} min`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} h`;
  return clinicDate(d);
}

// Formatação de um INSTANTE REAL (coluna timestamp: createdAt, performedAt etc.)
// no fuso da clínica (Brasília). O servidor roda em UTC, então formatar sem fuso
// mostra o dia/hora de UTC — perto da meia-noite o dia do calendário sai errado
// (ex.: registro às 22h BRT = 01h UTC do dia seguinte apareceria no dia seguinte).
// NÃO usar para horário de consulta (startsAt/endsAt), que é flutuante e deve ser
// renderizado SEM fuso para bater com a grade da agenda.
export function clinicDate(d: Date, opts: Intl.DateTimeFormatOptions = {}): string {
  return d.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", ...opts });
}

export function clinicDateTime(d: Date, opts: Intl.DateTimeFormatOptions = {}): string {
  return d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", ...opts });
}

// Data de HOJE no fuso da clínica como "YYYY-MM-DD" (formato aceito por <input
// type="date">). en-CA produz a ordem ISO. Útil p/ max/min de campos de data —
// ex.: nascimento e início de sintoma não podem estar no futuro. Estável entre
// SSR (servidor UTC) e hidratação: ambos forçam o fuso da clínica.
export function clinicTodayISO(d: Date = new Date()): string {
  return d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

export const paymentMethodLabel: Record<string, string> = {
  pix: "PIX",
  card: "Cartão",
  boleto: "Boleto",
};

export const paymentStatusLabel: Record<string, string> = {
  pending: "Pendente",
  paid: "Pago",
  canceled: "Cancelado",
  refunded: "Estornado",
  sent: "Enviada",
  awaiting: "Aguardando",
  partially_paid: "Parcial",
  failed: "Falhou",
  expired: "Expirada",
  in_dispute: "Em disputa",
  partially_refunded: "Estorno parcial",
};

// Classe de badge por estado da cobrança (spec 9.1 status chips). Reutilizado
// pela lista e pelo detalhe para manter o mesmo código de cor em todo lugar.
export const paymentStatusBadge: Record<string, string> = {
  pending: "badge-warn",
  sent: "badge-info",
  awaiting: "badge-info",
  paid: "badge-success",
  partially_paid: "badge-warn",
  failed: "badge-danger",
  expired: "badge-muted",
  canceled: "badge-muted",
  refunded: "badge-muted",
  partially_refunded: "badge-warn",
  in_dispute: "badge-danger",
};

export const triggerLabel: Record<string, string> = {
  appointment_reminder: "Lembrete de consulta",
  post_visit_followup: "Follow-up pós consulta",
  birthday: "Aniversário",
  lead_reactivation: "Reativar lead",
  no_show_recovery: "Recuperar falta",
  payment_overdue: "Cobrança vencida",
  payment_paid: "Pagamento confirmado",
  new_lead: "Novo lead",
  stage_change: "Mudança de etapa",
};

/**
 * Format a stored Brazilian phone/WhatsApp number for display.
 * Stored as digits, usually with country code 55, e.g. "5562999990003".
 * Returns "+55 (62) 99999-0003" for mobile, "+55 (62) 9999-0003" for landline.
 * Falls back to the original string when it does not match a known shape.
 */
export function formatPhone(raw?: string | null): string {
  if (!raw) return "—";
  const d = raw.replace(/\D/g, "");

  // With country code 55 (12 digits landline / 13 digits mobile).
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const area = d.slice(2, 4);
    const rest = d.slice(4);
    const mid = rest.length === 9 ? rest.slice(0, 5) : rest.slice(0, 4);
    const end = rest.length === 9 ? rest.slice(5) : rest.slice(4);
    return `+55 (${area}) ${mid}-${end}`;
  }

  // Without country code (10 digits landline / 11 digits mobile).
  if (d.length === 10 || d.length === 11) {
    const area = d.slice(0, 2);
    const rest = d.slice(2);
    const mid = rest.length === 9 ? rest.slice(0, 5) : rest.slice(0, 4);
    const end = rest.length === 9 ? rest.slice(5) : rest.slice(4);
    return `(${area}) ${mid}-${end}`;
  }

  return raw;
}
