// Apoio à prescrição (spec 8.3): catálogo curto para o seletor, marcação de
// controlados e uma checagem leve de alergia/interação. A base farmacológica
// completa (bulário, interações medicamentosas oficiais) e a assinatura legal
// via Memed/ICP-Brasil entram na fase de prescrição — aqui a checagem é um
// conjunto curado, suficiente para o fluxo e os alertas interruptivos.

export const COMMON_MEDS: string[] = [
  "Dipirona",
  "Paracetamol",
  "Ibuprofeno",
  "Naproxeno",
  "Diclofenaco",
  "Amoxicilina",
  "Azitromicina",
  "Cefalexina",
  "Omeprazol",
  "Losartana",
  "Hidroclorotiazida",
  "Metformina",
  "Prednisona",
  "Ciclobenzaprina",
  "Tramadol",
  "Codeína",
  "Clonazepam",
  "Diazepam",
  "Varfarina",
  "Ácido acetilsalicílico",
];

// Medicamentos controlados (regras extras e restrição de envio eletrônico).
const CONTROLLED = new Set(["tramadol", "codeina", "clonazepam", "diazepam", "morfina", "metilfenidato"]);

// Interações conhecidas (par de princípios ativos) — subconjunto curado.
const INTERACTIONS: { a: string; b: string; note: string }[] = [
  { a: "varfarina", b: "ibuprofeno", note: "Varfarina + AINE: risco aumentado de sangramento." },
  { a: "varfarina", b: "acido acetilsalicilico", note: "Varfarina + AAS: risco aumentado de sangramento." },
  { a: "varfarina", b: "naproxeno", note: "Varfarina + AINE: risco aumentado de sangramento." },
  { a: "tramadol", b: "clonazepam", note: "Opioide + benzodiazepínico: risco de depressão respiratória." },
  { a: "tramadol", b: "diazepam", note: "Opioide + benzodiazepínico: risco de depressão respiratória." },
  { a: "clonazepam", b: "diazepam", note: "Dois benzodiazepínicos: sedação excessiva." },
];

export function normalizeMed(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

export function isControlledName(name: string): boolean {
  const n = normalizeMed(name);
  return [...CONTROLLED].some((c) => n.includes(c));
}

// Compara os itens da receita com as alergias e as medicações em uso do
// paciente. Retorna os conflitos de alergia e os alertas de interação.
export function checkPrescriptionSafety(
  itemNames: string[],
  allergies: string[],
  currentMeds: string[],
): { allergyConflicts: string[]; interactionWarnings: string[] } {
  const items = itemNames.map(normalizeMed).filter(Boolean);
  const allgs = allergies.map(normalizeMed).filter(Boolean);
  const meds = currentMeds.map(normalizeMed).filter(Boolean);

  const allergyConflicts: string[] = [];
  for (const it of items) {
    for (const a of allgs) {
      if (it.includes(a) || a.includes(it)) {
        allergyConflicts.push(`Alergia registrada a "${a}" conflita com a prescrição de "${it}".`);
      }
    }
  }

  const interactionWarnings: string[] = [];
  const pool = [...items, ...meds];
  for (const rule of INTERACTIONS) {
    const hasA = pool.some((p) => p.includes(rule.a));
    const hasB = pool.some((p) => p.includes(rule.b));
    // Ao menos um dos dois deve vir da receita (senão não é alerta desta receita).
    const fromRx = items.some((p) => p.includes(rule.a) || p.includes(rule.b));
    if (hasA && hasB && fromRx) interactionWarnings.push(rule.note);
  }

  return {
    allergyConflicts: [...new Set(allergyConflicts)],
    interactionWarnings: [...new Set(interactionWarnings)],
  };
}
