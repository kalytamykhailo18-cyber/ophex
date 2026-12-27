// Base de conhecimento (spec 11.3) — helpers puros (sem imports server-only):
// rótulos de tipo/estado, dicas de correção de ingestão, varredura de dados
// sensíveis (LGPD), pontuação de recuperação (retrieval) e detecção de conflito.

import type { KbSourceType, KbSourceStatus } from "@/db/schema";
import { rankFacts, splitFacts } from "@/lib/retrieval";

export const sourceTypeLabel: Record<string, string> = {
  file: "Arquivo",
  text: "Texto",
  faq: "FAQ",
  link: "Link do site",
};

export const sourceStatusLabel: Record<string, string> = {
  processing: "Processando",
  ready: "Pronta",
  failed: "Falhou",
  outdated: "Desatualizada",
  disabled: "Desativada",
};
export const sourceStatusBadge: Record<string, string> = {
  processing: "badge-info",
  ready: "badge-success",
  failed: "badge-danger",
  outdated: "badge-warn",
  disabled: "badge-muted",
};

// Para estados que exigem ação, a dica de como resolver (spec 11.3).
export const statusFix: Record<string, string> = {
  processing: "A indexação está em andamento. Conclua para deixar a fonte pronta.",
  failed: "Verifique o arquivo (digitalização ilegível, protegido por senha, tipo não suportado ou grande demais) e reenvie.",
  outdated: "A fonte mudou. Reindexe para a IA passar a responder com o valor novo.",
  disabled: "Fonte desativada: a IA não a usa até ser reativada.",
};

// Tamanho legível.
export function humanSize(bytes: number): string {
  if (!bytes) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// Só fontes prontas E habilitadas participam das respostas.
export function sourceIsActive(status: string, enabled: boolean): boolean {
  return status === "ready" && enabled;
}

// Varredura heurística de dados sensíveis (LGPD): CPF, RG, cartão, e-mail+nome.
// Não substitui um scanner real; sinaliza para o gestor confirmar antes de indexar.
const CPF = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/;
const CARD = /\b(?:\d[ -]?){13,16}\b/;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/;
const RG = /\bRG\b|\bregistro geral\b/i;
export function scanSensitive(text: string): { flagged: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (CPF.test(text)) reasons.push("Possível CPF");
  if (CARD.test(text)) reasons.push("Possível cartão/número longo");
  if (EMAIL.test(text)) reasons.push("E-mail pessoal");
  if (RG.test(text)) reasons.push("Referência a RG");
  return { flagged: reasons.length > 0, reasons };
}

// Recuperação (retrieval) para o preview da base. Usa EXATAMENTE o mesmo núcleo
// do agente ao vivo (@/lib/retrieval): quebra as fontes ativas em fatos, ranqueia
// com casamento por prefixo/raiz + IDF, e devolve a melhor fonte com o trecho que
// o agente realmente usaria. O IDF é calculado sobre o corpus de TODAS as fontes
// ativas, para que os scores sejam comparáveis entre fontes.
export type RetrievalHit = { id: string; title: string; snippet: string; score: number };
export function retrieve(
  question: string,
  sources: { id: string; title: string; content: string; status: string; enabled: boolean }[],
  topK = 3,
): RetrievalHit[] {
  const active = sources.filter((s) => sourceIsActive(s.status, s.enabled));
  if (!active.length) return [];
  const facts: string[] = [];
  const owner = new Map<string, { id: string; title: string }>();
  for (const s of active) {
    for (const f of splitFacts(s.content)) {
      facts.push(f);
      if (!owner.has(f)) owner.set(f, { id: s.id, title: s.title });
    }
  }
  const ranked = rankFacts(facts, question); // já ordenado por score desc
  if (!ranked.length) return [];
  // Melhor fato por fonte (o primeiro visto por fonte é o de maior score).
  const bestBySource = new Map<string, RetrievalHit>();
  for (const { fact, score } of ranked) {
    const o = owner.get(fact);
    if (!o || bestBySource.has(o.id)) continue;
    bestBySource.set(o.id, { id: o.id, title: o.title, snippet: fact.trim().slice(0, 160), score });
  }
  return [...bestBySource.values()].sort((a, b) => b.score - a.score).slice(0, topK);
}

// Detecção simples de conflito: só sinaliza quando DUAS OU MAIS fontes ativas
// trazem valores "R$ x" e eles divergem (uma única tabela de preços com vários
// itens é legítima e não deve alertar). A IA não deve ter que adivinhar o preço.
export function detectPriceConflicts(sources: { content: string; status: string; enabled: boolean }[]): string[] {
  const perSource: Set<string>[] = [];
  for (const s of sources) {
    if (!sourceIsActive(s.status, s.enabled)) continue;
    const m = s.content.match(/R\$\s?\d{1,4}(?:[.,]\d{2})?/g);
    if (m) perSource.push(new Set(m.map((v) => v.replace(/\s/g, ""))));
  }
  if (perSource.length < 2) return [];
  const all = new Set<string>();
  for (const set of perSource) for (const v of set) all.add(v);
  return all.size > 1 ? [...all] : [];
}

export type { KbSourceType, KbSourceStatus };
