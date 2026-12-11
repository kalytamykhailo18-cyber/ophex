// §14.10 Canais e integrações — catálogo (puro) das plataformas externas e helpers
// de status/credencial. O catálogo diz o que a clínica precisa fornecer, o que
// depende de aprovação da plataforma e o que para de funcionar se desconectar.

export type IntegrationStatus = "not_connected" | "pending" | "connected" | "error";

export const STATUS_LABEL: Record<IntegrationStatus, string> = {
  not_connected: "Não conectado",
  pending: "Aguardando aprovação",
  connected: "Conectado",
  error: "Erro",
};
export const STATUS_BADGE: Record<IntegrationStatus, string> = {
  not_connected: "badge-muted",
  pending: "badge-warn",
  connected: "badge-success",
  error: "badge-danger",
};

export type IntegrationDef = {
  key: string;
  name: string;
  category: "Mensagens" | "Agenda" | "Marketing" | "Pagamentos";
  desc: string;
  // Rótulo do campo de credencial que a clínica fornece.
  credentialLabel: string;
  // Passos que a clínica precisa cumprir.
  provides: string[];
  // Se true, conectar deixa em "aguardando aprovação" da plataforma externa.
  externalApproval?: boolean;
  // O que a plataforma externa ainda precisa aprovar (quando externalApproval).
  approvalNote?: string;
  // Recursos que param de funcionar se esta integração cair.
  dependents: string[];
};

export const INTEGRATIONS: IntegrationDef[] = [
  {
    key: "whatsapp",
    name: "WhatsApp Business API",
    category: "Mensagens",
    desc: "Envio e recebimento de mensagens no inbox e nos lembretes.",
    credentialLabel: "Token permanente do WhatsApp Cloud API",
    provides: ["Número de telefone comercial verificado", "ID da conta do WhatsApp Business (WABA)", "Token permanente"],
    externalApproval: true,
    approvalNote: "A Meta precisa aprovar o número e a conta comercial. Isso leva de algumas horas a alguns dias e não é um erro do sistema.",
    dependents: ["Inbox de WhatsApp", "Lembretes automáticos", "Automações que enviam mensagem"],
  },
  {
    key: "instagram",
    name: "Instagram Direct",
    category: "Mensagens",
    desc: "Mensagens diretas do Instagram no mesmo inbox.",
    credentialLabel: "Token da conta do Instagram",
    provides: ["Conta profissional do Instagram vinculada a uma página", "Permissões de mensagens aprovadas"],
    externalApproval: true,
    approvalNote: "A Meta precisa liberar as permissões de mensagem do Instagram para o app.",
    dependents: ["Inbox de Instagram"],
  },
  {
    key: "gmail",
    name: "E-mail (Gmail)",
    category: "Mensagens",
    desc: "Envio de e-mails transacionais e de marketing pela conta da clínica.",
    credentialLabel: "Autorização do Google (OAuth)",
    provides: ["Conta Google da clínica", "Autorização de envio de e-mail"],
    dependents: ["E-mails de confirmação", "Campanhas por e-mail"],
  },
  {
    key: "google_calendar",
    name: "Google Agenda",
    category: "Agenda",
    desc: "Sincroniza as consultas com a agenda do Google dos profissionais.",
    credentialLabel: "Autorização do Google (OAuth)",
    provides: ["Conta Google de cada profissional", "Autorização de acesso à agenda"],
    dependents: ["Sincronização de consultas com o Google Agenda"],
  },
  {
    key: "meta_capi",
    name: "Meta Conversions API",
    category: "Marketing",
    desc: "Envia eventos de conversão à Meta para medir anúncios com mais precisão.",
    credentialLabel: "Token da Conversions API",
    provides: ["Pixel/conjunto de dados da Meta", "Token da Conversions API"],
    externalApproval: true,
    approvalNote: "Depende da verificação do negócio na Meta Business.",
    dependents: ["Medição de conversões de anúncios"],
  },
  {
    key: "asaas",
    name: "Asaas",
    category: "Pagamentos",
    desc: "Cobranças e links de pagamento dos pacientes (Pix, boleto, cartão).",
    credentialLabel: "Chave de API do Asaas",
    provides: ["Conta Asaas da clínica", "Chave de API de produção"],
    dependents: ["Links de pagamento", "Cobranças de pacientes", "Conciliação de repasses"],
  },
  {
    key: "stripe",
    name: "Stripe",
    category: "Pagamentos",
    desc: "Assinatura da própria clínica no Ophex.",
    credentialLabel: "Chave de API do Stripe",
    provides: ["Conta Stripe", "Chave de API"],
    dependents: ["Cobrança da assinatura Ophex"],
  },
];

const BY_KEY = new Map(INTEGRATIONS.map((i) => [i.key, i]));
export const integrationDef = (key: string): IntegrationDef | undefined => BY_KEY.get(key);
export const isIntegrationKey = (key: string): boolean => BY_KEY.has(key);

// Só os 4 últimos dígitos/caracteres da credencial são guardados para exibição.
export function last4(secret: string): string {
  const s = secret.trim();
  return s.length <= 4 ? s : s.slice(-4);
}

// Papéis que gerenciam integrações (spec 14.10): dono/admin.
export const INTEGRATION_ROLES = new Set(["owner", "admin"]);
export function canManageIntegrations(role: string): boolean {
  return INTEGRATION_ROLES.has(role);
}
