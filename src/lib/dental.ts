// Odontograma (Fase 7 §4.1): metadados de dentes e condições, reutilizados pela
// página e pela action. Notação FDI.

// Dentes permanentes por quadrante (cima-direita, cima-esquerda, baixo-esquerda,
// baixo-direita), na ordem em que aparecem na arcada.
export const PERMANENT_UPPER_RIGHT = ["18", "17", "16", "15", "14", "13", "12", "11"];
export const PERMANENT_UPPER_LEFT = ["21", "22", "23", "24", "25", "26", "27", "28"];
export const PERMANENT_LOWER_LEFT = ["31", "32", "33", "34", "35", "36", "37", "38"];
export const PERMANENT_LOWER_RIGHT = ["48", "47", "46", "45", "44", "43", "42", "41"];

// Dentes decíduos (leite), para odontopediatria.
export const DECIDUOUS_UPPER = ["55", "54", "53", "52", "51", "61", "62", "63", "64", "65"];
export const DECIDUOUS_LOWER = ["85", "84", "83", "82", "81", "71", "72", "73", "74", "75"];

export const ALL_TEETH = new Set<string>([
  ...PERMANENT_UPPER_RIGHT, ...PERMANENT_UPPER_LEFT, ...PERMANENT_LOWER_LEFT, ...PERMANENT_LOWER_RIGHT,
  ...DECIDUOUS_UPPER, ...DECIDUOUS_LOWER,
]);
// "arcada" = lançamento geral sem dente específico (ex.: higiene, observação).
export const isValidTooth = (t: string) => t === "arcada" || ALL_TEETH.has(t);

export type ToothCondition =
  | "healthy" | "caries" | "restored" | "crown" | "root_canal" | "extracted"
  | "missing" | "implant" | "sealant" | "fracture" | "other";

export const conditionLabel: Record<ToothCondition, string> = {
  healthy: "Hígido",
  caries: "Cárie",
  restored: "Restaurado",
  crown: "Coroa",
  root_canal: "Canal",
  extracted: "Extraído",
  missing: "Ausente",
  implant: "Implante",
  sealant: "Selante",
  fracture: "Fratura",
  other: "Outro",
};

// Cor do dente no mapa por condição (classes utilitárias já usadas no app).
export const conditionTone: Record<ToothCondition, string> = {
  healthy: "bg-surface-2 text-muted border-line",
  caries: "bg-danger-50 text-danger border-line",
  restored: "bg-brand-50 text-brand border-line",
  crown: "bg-amber-100 text-amber-800 border-amber-300",
  root_canal: "bg-purple-100 text-purple-800 border-purple-300",
  extracted: "bg-black/10 text-faint border-line line-through",
  missing: "bg-black/5 text-faint border-dashed border-line",
  implant: "bg-emerald-100 text-emerald-800 border-emerald-300",
  sealant: "bg-sky-100 text-sky-800 border-sky-300",
  fracture: "bg-orange-100 text-orange-800 border-orange-300",
  other: "bg-surface-2 text-muted border-line",
};

export const CONDITION_ORDER: ToothCondition[] = [
  "healthy", "caries", "restored", "crown", "root_canal", "sealant", "fracture", "implant", "extracted", "missing", "other",
];
