// Apoio ao pedido de exame (spec 8.4): catálogo curto para o seletor e alguns
// painéis que expandem em vários itens. O catálogo completo de exames (TUSS/lab)
// é um passo de dados posterior; aqui é um subconjunto curado, suficiente para
// o fluxo de pedido, painel e resultado.

export const COMMON_EXAMS: string[] = [
  "Hemograma completo",
  "Glicemia de jejum",
  "Hemoglobina glicada (HbA1c)",
  "Colesterol total e frações",
  "Triglicerídeos",
  "TSH",
  "T4 livre",
  "Creatinina",
  "Ureia",
  "TGO (AST)",
  "TGP (ALT)",
  "Ácido úrico",
  "Vitamina D (25-OH)",
  "PCR (proteína C reativa)",
  "Urina tipo I (EAS)",
  "Raio-X de coluna lombar",
  "Raio-X de joelho",
  "Ressonância magnética de joelho",
  "Ultrassonografia de abdome",
  "Eletrocardiograma",
];

// Painéis: um nome que expande em vários exames de uma vez.
export const EXAM_PANELS: { name: string; items: string[] }[] = [
  {
    name: "Check-up metabólico",
    items: ["Glicemia de jejum", "Hemoglobina glicada (HbA1c)", "Colesterol total e frações", "Triglicerídeos", "TSH"],
  },
  {
    name: "Função renal e hepática",
    items: ["Creatinina", "Ureia", "TGO (AST)", "TGP (ALT)", "Ácido úrico"],
  },
  {
    name: "Investigação de lombalgia",
    items: ["Raio-X de coluna lombar", "PCR (proteína C reativa)", "Hemograma completo"],
  },
];

export function findExamPanel(name: string): { name: string; items: string[] } | undefined {
  return EXAM_PANELS.find((p) => p.name === name);
}

export const examStatusLabel: Record<string, string> = {
  requested: "Solicitado",
  collected: "Coletado",
  result_pending: "Aguardando resultado",
  result_received: "Resultado recebido",
  reviewed: "Revisado",
};
export const examStatusBadge: Record<string, string> = {
  requested: "badge-muted",
  collected: "badge-warn",
  result_pending: "badge-warn",
  result_received: "badge-warn",
  reviewed: "badge-success",
};
export const examPriorityLabel: Record<string, string> = {
  routine: "Rotina",
  priority: "Prioritário",
  urgent: "Urgente",
};

// Próximo passo natural no ciclo de vida (botão "avançar"); null quando já está
// aguardando um resultado (que chega pelo upload) ou foi revisado.
export function nextExamStatus(status: string): string | null {
  if (status === "requested") return "collected";
  if (status === "collected") return "result_pending";
  return null;
}
