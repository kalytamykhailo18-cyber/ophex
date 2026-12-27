// Leitor de CSV mínimo e robusto (sem dependência externa). Entende aspas
// duplas, vírgula ou ponto-e-vírgula como separador, aspas escapadas ("") e
// quebras de linha dentro de campos entre aspas. Puro (client e server).

export type ParsedCsv = { headers: string[]; rows: string[][] };

function detectDelimiter(firstLine: string): "," | ";" {
  const commas = (firstLine.match(/,/g) ?? []).length;
  const semis = (firstLine.match(/;/g) ?? []).length;
  return semis > commas ? ";" : ",";
}

export function parseCsv(text: string): ParsedCsv {
  // Remove BOM e normaliza quebras de linha.
  const clean = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const firstLineEnd = clean.indexOf("\n");
  const firstLine = firstLineEnd === -1 ? clean : clean.slice(0, firstLineEnd);
  const delim = detectDelimiter(firstLine);

  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (inQuotes) {
      if (c === '"') {
        if (clean[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delim) {
      record.push(field); field = "";
    } else if (c === "\n") {
      record.push(field); field = "";
      records.push(record); record = [];
    } else {
      field += c;
    }
  }
  // Último campo/linha (se o arquivo não terminar com \n).
  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }

  // Descarta linhas totalmente vazias.
  const nonEmpty = records.filter((r) => r.some((v) => v.trim() !== ""));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };

  const headers = nonEmpty[0].map((h) => h.trim());
  const rows = nonEmpty.slice(1).map((r) => {
    // Normaliza o comprimento à quantidade de colunas do cabeçalho.
    const out = r.slice(0, headers.length).map((v) => v.trim());
    while (out.length < headers.length) out.push("");
    return out;
  });
  return { headers, rows };
}

// ---------------------------------------------------------------------------
// Escrita de CSV: célula compartilhada por todas as rotas de exportação.
//
// Além da citação RFC 4180 (envolver em aspas, dobrar aspas internas), NEUTRALIZA
// injeção de fórmula em CSV (CWE-1236): uma célula que começa com = + - @ (ou
// tab/CR/LF) é interpretada como FÓRMULA pelo Excel/Google Sheets ao abrir o
// arquivo. Como os dados exportados incluem texto digitado pelo usuário (nome do
// contato, descrição, fornecedor, pergunta extraída de uma conversa), um valor
// como =HYPERLINK(...) ou =cmd|... executaria na planilha da clínica. A célula de
// risco recebe um apóstrofo à frente para a planilha tratar como texto.
//
// Números e moeda (ex.: "-R$ 5,00") NÃO são marcados — não são fórmulas e o
// apóstrofo só sujaria o relatório financeiro.

// Casa números simples, porcentagens e moeda BRL (inclusive negativos como
// "-R$ 5,00"), para não marcar esses valores como fórmula.
const NUMERIC_LIKE = /^[-+]?\s?R?\$?\s?[\d.,\s]+%?$/;

export function csvCell(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return '""';
  if (typeof v === "number" || typeof v === "boolean") return `"${String(v)}"`;
  let s = String(v);
  const c = s[0];
  const risky =
    c === "=" ||
    c === "@" ||
    c === "\t" ||
    c === "\r" ||
    c === "\n" ||
    ((c === "-" || c === "+") && !NUMERIC_LIKE.test(s));
  if (risky) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
}

// Marca de ordem de byte (BOM) UTF-8: faz o Excel abrir o CSV em UTF-8 e não
// quebrar os acentos. Prefixa o conteúdo final do arquivo.
export const CSV_BOM = "\ufeff";
