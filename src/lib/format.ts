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
};

export const triggerLabel: Record<string, string> = {
  appointment_reminder: "Lembrete de consulta",
  post_visit_followup: "Follow-up pós consulta",
  birthday: "Aniversário",
  lead_reactivation: "Reativar lead",
  no_show_recovery: "Recuperar falta",
};
