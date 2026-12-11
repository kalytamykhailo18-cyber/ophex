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
