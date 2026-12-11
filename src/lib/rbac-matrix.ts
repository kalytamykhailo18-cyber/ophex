// §16 Matriz de permissões consolidada (módulo x papel preset). Referência de
// leitura, fiel à spec: resume, por módulo e papel base, o nível de acesso. É
// editorial (níveis F/E/V/V-/C/N/G), mais granular que o catálogo booleano de
// capabilities em lib/rbac — por isso vive à parte. Papéis personalizados
// sobrescrevem qualquer célula; o escopo de clínica se aplica por cima.
import type { Role } from "@/db/schema";

export type Level = "F" | "E" | "V" | "V-" | "C" | "N" | "G";

export const LEVEL_LABEL: Record<Level, string> = {
  F: "Completo",
  E: "Editar",
  V: "Ver",
  "V-": "Ver (resumo)",
  C: "Configurar",
  N: "Nenhum",
  G: "Sob concessão",
};
export const LEVEL_HINT: Record<Level, string> = {
  F: "Acesso completo dentro do escopo.",
  E: "Editar dentro do escopo.",
  V: "Somente leitura.",
  "V-": "Leitura limitada / resumo.",
  C: "Configurar.",
  N: "Sem acesso. A tela de acesso negado é exibida e o evento é auditado.",
  G: "Desligado por padrão; liberado só por um papel personalizado.",
};
export const LEVEL_BADGE: Record<Level, string> = {
  F: "badge-success",
  E: "badge-info",
  V: "badge-muted",
  "V-": "badge-muted",
  C: "badge-info",
  N: "badge-danger",
  G: "badge-warn",
};

// Legenda na ordem em que aparece na tela.
export const LEVEL_ORDER: Level[] = ["F", "E", "V", "V-", "C", "G", "N"];

export const MATRIX_ROLES: { key: Role; label: string }[] = [
  { key: "owner", label: "Dono" },
  { key: "admin", label: "Administrador" },
  { key: "manager", label: "Gerente" },
  { key: "doctor", label: "Profissional" },
  { key: "secretary", label: "Secretaria" },
];

export type Cell = { level: Level; note?: string };
export type MatrixRow = { module: string; cells: Record<Role, Cell> };

// Cada célula: "NÍVEL" ou "NÍVEL:observação". Fiel à tabela da spec (§16).
function row(module: string, owner: string, admin: string, manager: string, doctor: string, secretary: string): MatrixRow {
  const parse = (code: string): Cell => {
    const [lvl, ...rest] = code.split(":");
    return { level: lvl as Level, note: rest.join(":") || undefined };
  };
  return { module, cells: { owner: parse(owner), admin: parse(admin), manager: parse(manager), doctor: parse(doctor), secretary: parse(secretary) } };
}

export const RBAC_MATRIX: MatrixRow[] = [
  row("Painel", "F:comercial", "F:comercial", "F:comercial", "V:clínico", "V:balcão"),
  row("Funil (CRM)", "F", "F", "F", "G:ver", "E"),
  row("Lista de contatos", "F", "F", "F", "V-:próprios pacientes", "E"),
  row("Contato 360 — comercial", "F", "F", "F", "V-", "E"),
  row("Contato 360 — clínico", "V-:se permitido", "V-:se permitido", "V-:se permitido", "F:próprios pacientes", "N:só subconjunto administrativo"),
  row("Mensagens (inbox)", "F", "F", "F", "G:atribuídas", "F"),
  row("Agenda", "F", "F", "F", "E:próprios; vê os demais", "F:agendamento"),
  row("Prontuário / atendimentos", "N", "N", "N", "F:próprios pacientes", "N"),
  row("Prescrições / exames", "N", "N", "N", "F", "G:reimpressão/anexo"),
  row("Cobranças / pagamentos do paciente", "F", "F", "E:ver/editar", "G", "E:cobrança"),
  row("Contas a pagar/receber / conciliação", "F", "F", "G", "N", "N"),
  row("Assinatura da clínica (Stripe)", "F", "G", "N", "N", "N"),
  row("Tarefas", "F", "F", "F", "V:próprias", "E:próprias/equipe"),
  row("Relatórios", "F", "F", "F", "V-:própria produtividade", "V-"),
  row("Agentes de IA / conhecimento / sandbox", "F", "F", "G", "N", "N"),
  row("Registros de conversas de IA", "F", "F", "F", "N", "G"),
  row("Automações", "F", "F", "F", "N", "G"),
  row("Config. — usuários/papéis", "F", "F:não acima de si", "N", "N", "N"),
  row("Config. — funis/campos/serviços/agenda", "F", "F", "G", "N", "N"),
  row("Canais / integrações", "F", "F", "N", "N", "N"),
  row("Estoque", "F", "F", "E", "V-", "N"),
  row("Auditoria", "F", "F", "N", "N", "N"),
  row("LGPD / dados do titular", "F", "F", "N", "N", "N"),
  row("Back-office da plataforma", "N:inquilino", "N", "N", "N", "N"),
];

export const MATRIX_NOTES: string[] = [
  "Papéis personalizados sobrescrevem qualquer célula desta tabela.",
  "O escopo de clínica se aplica por cima: no nível da empresa (sem clínica) o alcance abrange todas as clínicas; preso a uma clínica, limita-se a ela.",
  "Todo acesso negado abre a tela de permissão negada e é registrado na auditoria.",
];
