// §13 Relatórios — registro e helpers puros (sem efeito de servidor). Princípios
// 13.0: um relatório nunca mostra o que o papel não vê em outro lugar (cada um
// declara a capability dos dados), honra o vínculo de clínica, e todo número diz
// seu período. O registro alimenta a home (13.1) e o gating por papel.
import type { Capability } from "@/lib/rbac";
import { saoPauloMonthStart, saoPauloYearStart } from "@/lib/tz";

export type ReportCategoryKey = "comercial" | "financeiro" | "agenda" | "ia" | "clinico" | "equipe";

export const REPORT_CATEGORIES: { key: ReportCategoryKey; title: string; hint: string }[] = [
  { key: "comercial", title: "Comercial / CRM", hint: "Como os leads viram pacientes." },
  { key: "financeiro", title: "Financeiro", hint: "Dinheiro recebido, a receber e a saúde da cobrança." },
  { key: "agenda", title: "Agenda e operação", hint: "Como a agenda roda de fato." },
  { key: "ia", title: "Desempenho da IA", hint: "Se a IA está valendo o custo." },
  { key: "clinico", title: "Indicadores clínicos", hint: "Indicadores operacionais, sem expor o conteúdo das notas." },
  { key: "equipe", title: "Produtividade da equipe", hint: "Carga e entrega por pessoa e time." },
];

export type ReportDef = {
  key: string;
  category: ReportCategoryKey;
  title: string;
  // Definição honesta do que o relatório conta (visível no hover — princípio 13.0).
  definition: string;
  cap: Capability;
  href: string;
  // Já construído? Os que ainda não existem aparecem como "Em breve" (sem link
  // morto), mas o registro já os declara para o gating e o roadmap.
  available: boolean;
  // Exige contexto clínico/gestão (spec 13.7): a capability sozinha não basta,
  // porque o balcão (secretária) também tem patients.view mas nunca vê indicadores
  // clínicos. Só papéis clínicos (médico/admin/dono) e de gestão (gerente) abrem.
  clinical?: boolean;
};

// Papéis com contexto clínico ou de gestão — os únicos que podem ver indicadores
// clínicos agregados (13.7). O balcão fica de fora.
const CLINICAL_CONTEXT_ROLES = new Set(["owner", "admin", "manager", "doctor"]);
export function hasClinicalContext(role: string | undefined): boolean {
  return !role || CLINICAL_CONTEXT_ROLES.has(role);
}

export const REPORTS: ReportDef[] = [
  {
    key: "comercial-funil",
    category: "comercial",
    title: "Funil de conversão",
    definition: "Contatos por etapa do funil, ganhos e perdas (com motivo) e leads por origem. Conta cada contato uma vez, pela etapa atual, no período de criação. Filtra por funil, período, clínica e etiqueta.",
    cap: "crm.view",
    href: "/relatorios/comercial",
    available: true,
  },
  {
    key: "financeiro-receita",
    category: "financeiro",
    title: "Receita e recebimentos",
    definition: "Recebido x a receber ao longo do tempo, por serviço e profissional, inadimplência e mix de meios de pagamento. Em BRL.",
    cap: "finance.view",
    href: "/relatorios/financeiro",
    available: true,
  },
  {
    key: "financeiro-mrr",
    category: "financeiro",
    title: "Receita recorrente (MRR)",
    definition: "Receita recebida mês a mês, uma estimativa de MRR pela média dos últimos meses fechados e quantos pacientes pagam de forma recorrente. Em BRL, regime de caixa.",
    cap: "finance.view",
    href: "/relatorios/mrr",
    available: true,
  },
  {
    key: "agenda-operacao",
    category: "agenda",
    title: "Agenda e ocupação",
    definition: "Consultas por status, taxa de falta e cancelamento, ocupação por profissional e tempo até a consulta.",
    cap: "agenda.view",
    href: "/relatorios/agenda",
    available: true,
  },
  {
    key: "ia-desempenho",
    category: "ia",
    title: "Desempenho da IA",
    definition: "Conversas atendidas por IA x humano, taxas de resolução e de agendamento, repasses e custo por agendamento.",
    cap: "ai.view",
    href: "/relatorios/ia",
    available: true,
  },
  {
    key: "clinico-indicadores",
    category: "clinico",
    title: "Indicadores clínicos",
    definition: "Atendimentos concluídos, procedimentos, exames e taxas de retorno — como contagens e taxas, nunca o texto clínico.",
    cap: "patients.view",
    href: "/relatorios/clinico",
    available: true,
    clinical: true,
  },
  {
    key: "equipe-produtividade",
    category: "equipe",
    title: "Produtividade da equipe",
    definition: "Tarefas concluídas x atrasadas (pelo responsável), tempo de primeira resposta no atendimento humano e consultas atendidas por profissional, por pessoa e time. Conversão por pessoa entra num próximo passo.",
    cap: "tasks.view",
    href: "/relatorios/equipe",
    available: true,
  },
];

export const reportByKey = (key: string): ReportDef | undefined => REPORTS.find((r) => r.key === key);

// Relatórios que o papel pode ver (mesma permissão dos dados — 13.0). O papel é
// opcional: quando informado, aplica o gate clínico (13.7) além da capability.
export function visibleReports(caps: string[], role?: string): ReportDef[] {
  const set = new Set(caps);
  return REPORTS.filter((r) => set.has(r.cap) && (!r.clinical || hasClinicalContext(role)));
}
// Categorias com ao menos um relatório visível (categoria vazia é escondida, não
// mostrada travada — 13.1).
export function visibleCategories(caps: string[], role?: string): { cat: (typeof REPORT_CATEGORIES)[number]; reports: ReportDef[] }[] {
  const vis = visibleReports(caps, role);
  return REPORT_CATEGORIES.map((cat) => ({ cat, reports: vis.filter((r) => r.category === cat.key) })).filter((g) => g.reports.length > 0);
}

// --- Períodos ---------------------------------------------------------------
export const RANGES: { key: string; label: string }[] = [
  { key: "7d", label: "Últimos 7 dias" },
  { key: "30d", label: "Últimos 30 dias" },
  { key: "90d", label: "Últimos 90 dias" },
  { key: "mtd", label: "Mês atual" },
  { key: "ytd", label: "Ano atual" },
  { key: "all", label: "Todo o período" },
];
export const rangeLabel = (key: string): string => RANGES.find((r) => r.key === key)?.label ?? "Últimos 30 dias";
export const isRange = (v: string | undefined): boolean => !!v && RANGES.some((r) => r.key === v);

// Converte a chave do período em datas. partial = período ainda em curso (mês/ano
// atual), que deve ser rotulado como parcial, não final (princípio 13.0).
export function rangeToDates(key: string, now: Date = new Date()): { start: Date | null; end: Date; partial: boolean } {
  const end = now;
  switch (key) {
    case "7d":
      return { start: new Date(now.getTime() - 7 * 86400000), end, partial: false };
    case "90d":
      return { start: new Date(now.getTime() - 90 * 86400000), end, partial: false };
    case "mtd":
      // Início do mês/ano no fuso da clínica (Brasília), não no do servidor (UTC):
      // senão "Mês atual"/"Ano atual" incluíam ~3h do período SP anterior perto da
      // virada, divergindo do bucketing SP do reports-server (ymInSaoPaulo).
      return { start: saoPauloMonthStart(now), end, partial: true };
    case "ytd":
      return { start: saoPauloYearStart(now), end, partial: true };
    case "all":
      return { start: null, end, partial: false };
    case "30d":
    default:
      return { start: new Date(now.getTime() - 30 * 86400000), end, partial: false };
  }
}

// Monta o link de um relatório carregando o período e a clínica da home (13.1).
// pipelineId é opcional: o relatório comercial o carrega para manter o funil
// selecionado ao trocar período/clínica.
export function reportHref(base: string, range?: string, clinicId?: string | null, pipelineId?: string | null, tagId?: string | null): string {
  const p = new URLSearchParams();
  if (range) p.set("range", range);
  if (clinicId) p.set("clinic", clinicId);
  if (pipelineId) p.set("pipeline", pipelineId);
  if (tagId) p.set("tag", tagId);
  const s = p.toString();
  return s ? `${base}?${s}` : base;
}

export const MAX_RECENT = 6;
