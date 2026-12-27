// Encaminhamentos e compartilhamento entre profissionais (spec 8.10).
// Papéis com acesso clínico podem encaminhar; o acesso concedido por um
// encaminhamento interno é escopado e auditado. Papéis não-clínicos nunca
// enxergam o conteúdo clínico do encaminhamento.

export const CLINICAL_ROLES = new Set(["doctor", "admin", "owner"]);

export function isClinicalRole(role: string): boolean {
  return CLINICAL_ROLES.has(role);
}

export type ReferralStatus = "sent" | "accepted" | "completed" | "declined" | "returned" | "cancelled";
export type ReferralType = "internal" | "external";

export const REFERRAL_STATUS_LABEL: Record<ReferralStatus, string> = {
  sent: "Enviado",
  accepted: "Aceito",
  completed: "Concluído",
  declined: "Recusado",
  returned: "Devolvido",
  cancelled: "Cancelado",
};

export const REFERRAL_STATUS_BADGE: Record<ReferralStatus, string> = {
  sent: "badge-warn",
  accepted: "badge-info",
  completed: "badge-success",
  declined: "badge-danger",
  returned: "badge-danger",
  cancelled: "badge-muted",
};

export function referralStatusLabel(s: string): string {
  return REFERRAL_STATUS_LABEL[s as ReferralStatus] ?? s;
}
export function referralStatusBadge(s: string): string {
  return REFERRAL_STATUS_BADGE[s as ReferralStatus] ?? "badge-muted";
}

export function referralTypeLabel(t: string): string {
  return t === "internal" ? "Interno" : "Externo";
}

// Um encaminhamento está "em aberto" (ainda cobra ação de alguém) quando foi
// enviado ou aceito; recusado/devolvido/concluído já encerraram o ciclo.
export function isOpenReferral(status: string): boolean {
  return status === "sent" || status === "accepted";
}
