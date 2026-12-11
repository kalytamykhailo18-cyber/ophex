// §14.5 Personalização do painel — catálogo de blocos (tiles) e resolução do
// layout. Puro (sem servidor). Cada bloco declara a capability que exige e, se for
// clínico, o papel. O painel de cada pessoa = layout pessoal → padrão do papel →
// padrão do sistema, sempre filtrado pelo que ela pode ver.
import { isClinicalRole } from "@/lib/referrals";

export type TileKey =
  | "stat_today"
  | "stat_pending"
  | "stat_patients"
  | "stat_revenue"
  | "stat_tasks"
  | "today_agenda"
  | "funnel"
  | "clinical_alerts";

export type TileDef = {
  key: TileKey;
  title: string;
  desc: string;
  cap: string; // capability exigida
  clinical?: boolean; // além da capability, só para o time clínico
  span: 1 | 2 | 3 | 4; // colunas na grade de 4 do painel
};

export const TILES: TileDef[] = [
  { key: "stat_today", title: "Consultas hoje", desc: "Total de consultas do dia.", cap: "agenda.view", span: 1 },
  { key: "stat_pending", title: "Aguardando confirmação", desc: "Consultas ainda não confirmadas.", cap: "agenda.view", span: 1 },
  { key: "stat_patients", title: "Pacientes", desc: "Total de pacientes e novos leads.", cap: "patients.view", span: 1 },
  { key: "stat_revenue", title: "Receita no mês", desc: "Pagamentos recebidos no mês.", cap: "finance.view", span: 1 },
  { key: "stat_tasks", title: "Tarefas abertas", desc: "Tarefas em aberto atribuídas a você.", cap: "tasks.view", span: 1 },
  { key: "clinical_alerts", title: "Alertas clínicos", desc: "Pendências clínicas que precisam de ação.", cap: "patients.view", clinical: true, span: 4 },
  { key: "today_agenda", title: "Agenda de hoje", desc: "Lista das consultas do dia.", cap: "agenda.view", span: 3 },
  { key: "funnel", title: "Funil de pacientes", desc: "Distribuição dos contatos pelas etapas.", cap: "crm.view", span: 2 },
];

const BY_KEY = new Map(TILES.map((t) => [t.key, t]));
export const tileDef = (k: string): TileDef | undefined => BY_KEY.get(k as TileKey);
export const isTileKey = (k: string): k is TileKey => BY_KEY.has(k as TileKey);

// Uma pessoa vê um bloco se tem a capability e, sendo clínico o bloco, o papel.
export function canSeeTile(def: TileDef, caps: string[], role: string): boolean {
  if (!caps.includes(def.cap)) return false;
  if (def.clinical && !isClinicalRole(role)) return false;
  return true;
}

// Blocos disponíveis para montar o painel (os que a pessoa pode ver).
export function availableTiles(caps: string[], role: string): TileDef[] {
  return TILES.filter((t) => canSeeTile(t, caps, role));
}

// Padrão de sistema por papel — ordem inicial sensata; filtrada por permissão
// depois, então pode listar blocos que certos papéis não terão.
const SYSTEM_DEFAULTS: Record<string, TileKey[]> = {
  owner: ["stat_today", "stat_pending", "stat_patients", "stat_revenue", "today_agenda", "funnel"],
  admin: ["stat_today", "stat_pending", "stat_patients", "stat_revenue", "today_agenda", "funnel"],
  manager: ["stat_today", "stat_pending", "stat_patients", "stat_revenue", "today_agenda", "funnel"],
  secretary: ["stat_today", "stat_pending", "stat_patients", "stat_revenue", "today_agenda", "funnel"],
  doctor: ["clinical_alerts", "stat_today", "stat_patients", "stat_tasks", "today_agenda"],
};
export function systemDefaultFor(role: string): TileKey[] {
  return SYSTEM_DEFAULTS[role] ?? SYSTEM_DEFAULTS.admin;
}

// Resolve a ordem final de blocos: layout escolhido (pessoal ou padrão do papel)
// ou o padrão do sistema; remove chaves inválidas e as que a pessoa não pode ver.
export function resolveTileOrder(
  saved: string[] | null,
  roleDefault: string[] | null,
  caps: string[],
  role: string,
): TileKey[] {
  const base = saved ?? roleDefault ?? systemDefaultFor(role);
  const seen = new Set<string>();
  const out: TileKey[] = [];
  for (const k of base) {
    if (!isTileKey(k) || seen.has(k)) continue;
    const def = BY_KEY.get(k)!;
    if (!canSeeTile(def, caps, role)) continue;
    seen.add(k);
    out.push(k);
  }
  return out;
}
