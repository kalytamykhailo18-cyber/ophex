// LGPD, consentimento e direitos do titular (spec 14.14) — regras puras.
// Sem acesso a banco ou sessão: catálogos, rótulos e o que a anonimização
// remove x preserva. Dados de saúde são sensíveis; a clínica tem deveres de
// retenção (CFM para prontuário, fisco para financeiro) que convivem com o
// direito do titular de ter seus dados pessoais removidos.
import type { Role } from "@/db/schema";

// Só dono e administrador operam direitos do titular e retenção. Gerente faz a
// gestão do dia a dia do contato, mas não exclusão/anonimização nem retenção.
export function canManageLgpd(role: Role): boolean {
  return role === "owner" || role === "admin";
}

// --- Consentimento ----------------------------------------------------------

export type ConsentStatus = "unknown" | "granted" | "withdrawn";

export const CONSENT_LABEL: Record<ConsentStatus, string> = {
  unknown: "Não informado",
  granted: "Consentimento registrado",
  withdrawn: "Consentimento retirado",
};

export const CONSENT_BADGE: Record<ConsentStatus, string> = {
  unknown: "badge-muted",
  granted: "badge-success",
  withdrawn: "badge-danger",
};

// --- Retenção por tipo de dado ----------------------------------------------

export type RetentionType = {
  key: string;
  label: string;
  desc: string;
  // Piso legal em meses: a clínica não pode reter por menos do que a lei exige.
  // 0 = sem piso (a clínica define livremente, inclusive guardar só o necessário).
  minMonths: number;
  // Padrão sugerido quando a empresa ainda não configurou.
  defaultMonths: number;
  legalNote: string;
};

export const RETENTION_TYPES: RetentionType[] = [
  {
    key: "clinical",
    label: "Prontuário e registros clínicos",
    desc: "Atendimentos, prescrições, exames, procedimentos e documentos clínicos.",
    minMonths: 240,
    defaultMonths: 240,
    legalNote: "O CFM exige guardar o prontuário por no mínimo 20 anos.",
  },
  {
    key: "financial",
    label: "Registros financeiros e fiscais",
    desc: "Cobranças, pagamentos, recibos e notas.",
    minMonths: 60,
    defaultMonths: 60,
    legalNote: "A legislação fiscal exige guardar documentos por no mínimo 5 anos.",
  },
  {
    key: "messages",
    label: "Conversas e mensagens",
    desc: "Histórico de WhatsApp e demais canais com o contato.",
    minMonths: 0,
    defaultMonths: 24,
    legalNote: "Sem piso legal: guarde apenas o necessário para o atendimento.",
  },
  {
    key: "marketing",
    label: "Leads e dados de marketing",
    desc: "Contatos que ainda não viraram pacientes e dados de origem.",
    minMonths: 0,
    defaultMonths: 12,
    legalNote: "Sem piso legal: revise periodicamente e descarte o que não usa.",
  },
  {
    key: "audit",
    label: "Trilha de auditoria",
    desc: "Registro de quem fez o quê, para segurança e prestação de contas.",
    minMonths: 60,
    defaultMonths: 60,
    legalNote: "Mantida para segurança e obrigações de prestação de contas.",
  },
];

export function retentionType(key: string): RetentionType | undefined {
  return RETENTION_TYPES.find((t) => t.key === key);
}

// Meses efetivos: respeita o piso legal mesmo que o salvo seja menor. Um valor
// de 0 só é permitido quando o tipo não tem piso.
export function effectiveMonths(t: RetentionType, stored: number | null | undefined): number {
  const v = typeof stored === "number" && Number.isFinite(stored) ? Math.max(0, Math.trunc(stored)) : t.defaultMonths;
  if (t.minMonths > 0) return Math.max(t.minMonths, v);
  return v;
}

export function retentionLabel(months: number): string {
  if (months <= 0) return "Indefinido";
  if (months % 12 === 0) {
    const y = months / 12;
    return y === 1 ? "1 ano" : `${y} anos`;
  }
  return months === 1 ? "1 mês" : `${months} meses`;
}

// --- Anonimização: o que sai e o que fica -----------------------------------

// Mostrado ao operador antes da confirmação, para que a decisão seja informada.
export const ANONYMIZE_REMOVED: string[] = [
  "Nome, telefone, e-mail e CPF",
  "Data de nascimento e observações do cadastro",
  "Responsável, convênio e campos personalizados",
  "Nome e telefone nas conversas do inbox",
];

export const ANONYMIZE_KEPT: string[] = [
  "Prontuário e registros clínicos (retenção do CFM)",
  "Cobranças e pagamentos (retenção fiscal)",
  "Trilha de auditoria da própria anonimização",
];

// Texto exibido no lugar dos dados pessoais de um titular anonimizado.
export const ANONYMIZED_NAME = "Titular removido (LGPD)";

// Palavra que o operador precisa digitar para confirmar a ação irreversível.
export const ANONYMIZE_CONFIRM_WORD = "ANONIMIZAR";
