// Catálogo reduzido de CID-10 para o seletor de diagnóstico do atendimento
// (spec 8.2 "CID-10 diagnosis picker with search"). É um subconjunto curado dos
// códigos mais comuns na atenção ambulatorial/ortopédica — a importação da tabela
// oficial completa do CID-10 é um passo de dados posterior. A busca casa por
// código ou por descrição, sem acento.

export type Cid10 = { code: string; label: string };

export const CID10: Cid10[] = [
  { code: "M54.5", label: "Dor lombar baixa" },
  { code: "M54.4", label: "Lumbago com ciática" },
  { code: "M54.2", label: "Cervicalgia" },
  { code: "M54.6", label: "Dor na coluna torácica" },
  { code: "M51.1", label: "Transtorno de disco lombar com radiculopatia" },
  { code: "M75.1", label: "Síndrome do manguito rotador" },
  { code: "M77.1", label: "Epicondilite lateral (cotovelo de tenista)" },
  { code: "M17.9", label: "Gonartrose (artrose do joelho)" },
  { code: "M16.9", label: "Coxartrose (artrose do quadril)" },
  { code: "M19.9", label: "Artrose não especificada" },
  { code: "M25.5", label: "Dor articular" },
  { code: "M79.7", label: "Fibromialgia" },
  { code: "M23.2", label: "Lesão do menisco por ruptura antiga" },
  { code: "S83.5", label: "Entorse de joelho (ligamento cruzado)" },
  { code: "S93.4", label: "Entorse de tornozelo" },
  { code: "M62.6", label: "Distensão muscular" },
  { code: "M81.0", label: "Osteoporose pós-menopausa" },
  { code: "I10", label: "Hipertensão arterial essencial" },
  { code: "E11.9", label: "Diabetes mellitus tipo 2 sem complicações" },
  { code: "E66.9", label: "Obesidade não especificada" },
  { code: "E78.5", label: "Dislipidemia não especificada" },
  { code: "F41.1", label: "Transtorno de ansiedade generalizada" },
  { code: "F32.9", label: "Episódio depressivo não especificado" },
  { code: "G43.9", label: "Enxaqueca não especificada" },
  { code: "J00", label: "Nasofaringite aguda (resfriado comum)" },
  { code: "J02.9", label: "Faringite aguda não especificada" },
  { code: "J06.9", label: "Infecção aguda das vias aéreas superiores" },
  { code: "K21.9", label: "Doença do refluxo gastroesofágico" },
  { code: "K29.7", label: "Gastrite não especificada" },
  { code: "N39.0", label: "Infecção do trato urinário" },
  { code: "R51", label: "Cefaleia" },
  { code: "R52.9", label: "Dor não especificada" },
  { code: "R05", label: "Tosse" },
  { code: "R50.9", label: "Febre não especificada" },
  { code: "Z00.0", label: "Exame médico geral" },
  { code: "Z09.9", label: "Exame de acompanhamento após tratamento" },
];

function strip(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();
}

// Busca por código ou descrição (ignora acento e caixa). Limite padrão de 8.
export function searchCid10(query: string, limit = 8): Cid10[] {
  const q = strip(query.trim());
  if (!q) return [];
  return CID10.filter((c) => strip(c.code).includes(q) || strip(c.label).includes(q)).slice(0, limit);
}

export function findCid10(code: string): Cid10 | undefined {
  return CID10.find((c) => c.code.toLowerCase() === code.trim().toLowerCase());
}
