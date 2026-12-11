// §14.4 Funis e etapas — helpers puros (sem servidor): paleta de cores das etapas,
// tipos de etapa (aberta/ganho/perda), slug de chave e as etapas de sistema do
// funil padrão. A cor guardada é um NOME de tom (ex.: "sky"), que vira classes
// Tailwind aqui — assim o editor mostra uma paleta fixa e o board fica consistente.

export type StageKind = "open" | "won" | "lost";

export const STAGE_KINDS: { value: StageKind; label: string; hint: string }[] = [
  { value: "open", label: "Em andamento", hint: "Etapa comum do funil." },
  { value: "won", label: "Ganho", hint: "Fecha o contato como convertido (ex.: Atendido)." },
  { value: "lost", label: "Perda", hint: "Fecha o contato como perdido (ex.: Desistiu)." },
];
export const stageKindLabel = (v: string) => STAGE_KINDS.find((k) => k.value === v)?.label ?? v;
export function isStageKind(v: string): v is StageKind {
  return STAGE_KINDS.some((k) => k.value === v);
}

// Paleta fixa de tons. dot = bolinha/barra da coluna; badge = pílula de etapa.
export const STAGE_PALETTE: { name: string; label: string; dot: string; badge: string }[] = [
  { name: "sky", label: "Azul-céu", dot: "bg-sky-400", badge: "bg-sky-100 text-sky-800" },
  { name: "violet", label: "Violeta", dot: "bg-violet-400", badge: "bg-violet-100 text-violet-800" },
  { name: "amber", label: "Âmbar", dot: "bg-amber-400", badge: "bg-amber-100 text-amber-800" },
  { name: "emerald", label: "Esmeralda", dot: "bg-emerald-500", badge: "bg-emerald-100 text-emerald-800" },
  { name: "teal", label: "Verde-azulado", dot: "bg-teal-500", badge: "bg-teal-100 text-teal-800" },
  { name: "rose", label: "Rosa", dot: "bg-rose-400", badge: "bg-rose-100 text-rose-800" },
  { name: "blue", label: "Azul", dot: "bg-blue-500", badge: "bg-blue-100 text-blue-800" },
  { name: "indigo", label: "Índigo", dot: "bg-indigo-500", badge: "bg-indigo-100 text-indigo-800" },
  { name: "orange", label: "Laranja", dot: "bg-orange-400", badge: "bg-orange-100 text-orange-800" },
  { name: "slate", label: "Cinza", dot: "bg-slate-400", badge: "bg-slate-100 text-slate-700" },
];
const DEFAULT_TONE = STAGE_PALETTE[0];
const tone = (name: string) => STAGE_PALETTE.find((p) => p.name === name) ?? DEFAULT_TONE;
export const colorDot = (name: string) => tone(name).dot;
export const colorBadge = (name: string) => tone(name).badge;
export const isPaletteColor = (name: string) => STAGE_PALETTE.some((p) => p.name === name);

// Slug estável a partir de um rótulo (chave da etapa). Mantém só letras/números.
export function slugifyStageKey(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
}

// Etapas de sistema do funil padrão: espelham o funil atual, para os dados e os
// relatórios existentes continuarem válidos. Chaves NÃO mudam.
export const DEFAULT_SYSTEM_STAGES: { key: string; label: string; color: string; kind: StageKind }[] = [
  { key: "lead", label: "Novo lead", color: "sky", kind: "open" },
  { key: "contacted", label: "Em contato", color: "violet", kind: "open" },
  { key: "scheduled", label: "Agendado", color: "amber", kind: "open" },
  { key: "attended", label: "Atendido", color: "emerald", kind: "won" },
  { key: "follow_up", label: "Retorno", color: "teal", kind: "open" },
];
