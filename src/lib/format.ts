export function brl(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function timeAgo(d: Date): string {
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return "agora";
  if (mins < 60) return `${mins} min`;
  const h = Math.round(mins / 60);
  if (h < 24) return `${h} h`;
  return d.toLocaleDateString("pt-BR");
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
