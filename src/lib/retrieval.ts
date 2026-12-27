// Núcleo PURO de recuperação (retrieval) do conhecimento — sem imports
// server-only, testável e compartilhado pelo runtime ao vivo, pelo sandbox e
// pelo preview da base. Ranqueia "fatos" (linhas/frases) por relevância a uma
// pergunta, com qualidade acima da simples contagem de palavras:
//   - normaliza sem acento e remove stopwords PT;
//   - casa por PREFIXO/raiz, lidando com plural e flexões ("preço"/"preços",
//     "horário"/"horas", "estaciona"/"estacionamento");
//   - pondera por IDF (termo raro e informativo pesa mais que termo comum);
//   - respeita um ORÇAMENTO de profundidade (nº de fatos + nº de caracteres)
//     por nível configurado pela clínica.

export type RetrievalDepth = "minimal" | "standard" | "generous";

export const DEPTH_BUDGET: Record<RetrievalDepth, { maxFacts: number; maxChars: number }> = {
  minimal: { maxFacts: 2, maxChars: 400 },
  standard: { maxFacts: 4, maxChars: 900 },
  generous: { maxFacts: 8, maxChars: 1800 },
};

export function asDepth(v: unknown): RetrievalDepth {
  return v === "minimal" || v === "generous" ? v : "standard";
}

const STOP = new Set([
  "a", "o", "os", "as", "de", "da", "do", "das", "dos", "e", "ou", "que", "um", "uma", "uns", "umas",
  "para", "pra", "por", "com", "sem", "em", "no", "na", "nos", "nas", "ao", "aos", "se", "sua", "seu",
  "meu", "minha", "qual", "quais", "quanto", "quanta", "quando", "onde", "como", "me", "te", "voce", "voces",
  "eu", "ele", "ela", "isso", "esse", "essa", "este", "esta", "tem", "ter", "e", "ser", "sao", "ja", "mais",
  "muito", "aqui", "ai", "la", "sobre", "the", "of",
]);

export function foldText(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export function tokenize(s: string): string[] {
  return foldText(s)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !STOP.has(t));
}

// Quebra um texto em unidades de "fato" (linha, depois frase), apara, descarta
// fragmentos minúsculos e remove duplicatas.
export function splitFacts(text: string): string[] {
  const parts = text
    .split(/\n+|(?<=[.;!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const k = foldText(p);
    if (!seen.has(k)) {
      seen.add(k);
      out.push(p);
    }
  }
  return out;
}

// Peso do casamento entre um termo da pergunta e um termo do fato:
// exato = 1; mesmo prefixo (>=4 chars, até 5) = 0.6 (cobre plural/flexão).
function matchWeight(q: string, t: string): number {
  if (q === t) return 1;
  if (q.length >= 4 && t.length >= 4) {
    const p = Math.min(q.length, t.length, 5);
    if (q.slice(0, p) === t.slice(0, p)) return 0.6;
  }
  return 0;
}

// Ranqueia fatos por sobreposição ponderada por IDF com a pergunta.
export function rankFacts(facts: string[], query: string): { fact: string; score: number }[] {
  const qTokens = [...new Set(tokenize(query))];
  if (!qTokens.length || !facts.length) return [];
  const factTokens = facts.map(tokenize);
  const N = facts.length;

  // IDF por termo da pergunta: termo que aparece em poucos fatos pesa mais.
  const idf = new Map<string, number>();
  for (const qt of qTokens) {
    let df = 0;
    for (const ft of factTokens) if (ft.some((t) => matchWeight(qt, t) > 0)) df++;
    idf.set(qt, df === 0 ? 0 : Math.log(1 + N / df));
  }

  return facts
    .map((fact, i) => {
      const ft = factTokens[i];
      let score = 0;
      for (const qt of qTokens) {
        let best = 0;
        for (const t of ft) {
          const w = matchWeight(qt, t);
          if (w > best) best = w;
          if (best === 1) break;
        }
        if (best > 0) score += best * (idf.get(qt) ?? 0);
      }
      // Leve normalização por tamanho: evita favorecer um fato longo só por ter
      // mais palavras, sem anular o ganho de casar vários termos da pergunta.
      const lenPenalty = 1 / (1 + Math.log(1 + ft.length / 12));
      return { fact, score: score * lenPenalty };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
}

// Melhores fatos de uma nota de conhecimento para a pergunta, dentro do
// orçamento de profundidade. Devolve [] quando nada é relevante (o chamador não
// inventa: responde de forma geral ou encaminha).
export function topKnowledge(note: string, query: string, depth: RetrievalDepth = "standard"): string[] {
  const { maxFacts, maxChars } = DEPTH_BUDGET[depth];
  const ranked = rankFacts(splitFacts(note), query);
  const out: string[] = [];
  let chars = 0;
  for (const { fact } of ranked) {
    if (out.length >= maxFacts) break;
    if (out.length >= 1 && chars + fact.length > maxChars) break;
    out.push(fact);
    chars += fact.length;
  }
  return out;
}
