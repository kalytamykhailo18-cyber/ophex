import "server-only";

// §6.7 Exportação em PDF sem dependência externa (feito à mão): gera um PDF de
// texto simples (A4, Helvetica/Helvetica-Bold, codificação WinAnsi para acentos).
// Suficiente para relatórios tabulares em linhas "rótulo … valor"; evita puxar uma
// biblioteca pesada só para imprimir um relatório.

export type PdfLine = {
  text: string;
  size?: number; // corpo da fonte em pontos (padrão 11)
  bold?: boolean;
  gap?: number; // espaço extra abaixo da linha (pontos)
  indent?: number; // recuo à esquerda (pontos)
};

const PAGE_W = 595; // A4 em pontos
const PAGE_H = 842;
const MARGIN = 56;

// WinAnsiEncoding (CP1252) difere do latin1 na faixa 0x80-0x9F: lá moram as aspas
// e travessões "inteligentes", reticências, etc. Como o conteúdo é escrito no
// buffer em latin1, um ponto Unicode como “ (U+201C) ou … (U+2026) teria só o byte
// baixo gravado (0x1C, um controle; 0x26, um "&") — o glifo some ou vira lixo no
// PDF. Texto digitado pelo usuário (nome do funil, motivo de perda, valor de campo
// personalizado) costuma trazer essa pontuação ao colar de outro lugar. Mapeamos
// esses pontos para o BYTE correto do CP1252 antes de gravar.
const WINANSI: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85,
  0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a,
  0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e, 0x2018: 0x91, 0x2019: 0x92,
  0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97,
  0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c,
  0x017e: 0x9e, 0x0178: 0x9f,
};

// Converte para WinAnsi: mantém 0x00-0xFF (latin1 == CP1252 nessa faixa, exceto os
// controles), traduz a pontuação Unicode conhecida para seu byte CP1252 e troca
// qualquer outro ponto fora da faixa (emoji, caracteres de outros alfabetos) por
// "?" — nunca deixa um byte de controle acidental no fluxo.
function toWinAnsi(s: string): string {
  let out = "";
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (cp <= 0xff) out += ch;
    else if (WINANSI[cp] !== undefined) out += String.fromCharCode(WINANSI[cp]);
    else out += "?";
  }
  return out;
}

// Escapa os caracteres especiais de string literal do PDF (após normalizar o texto
// para WinAnsi, para o byte gravado em latin1 bater com a codificação da fonte).
const esc = (s: string) => toWinAnsi(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[\r\n]+/g, " ");

export function textPdf(title: string, lines: PdfLine[]): Buffer {
  const all: PdfLine[] = [{ text: title, size: 17, bold: true, gap: 12 }, ...lines];

  // Pagina as linhas em páginas A4, guardando a posição y (origem no rodapé).
  const maxY = PAGE_H - MARGIN;
  const minY = MARGIN;
  type Placed = { l: PdfLine; y: number };
  const pages: Placed[][] = [];
  let page: Placed[] = [];
  let y = maxY;
  for (const l of all) {
    const size = l.size ?? 11;
    const advance = size + 6 + (l.gap ?? 0);
    if (y - advance < minY && page.length > 0) {
      pages.push(page);
      page = [];
      y = maxY;
    }
    page.push({ l, y: y - size });
    y -= advance;
  }
  if (page.length > 0) pages.push(page);
  if (pages.length === 0) pages.push([]);

  // Monta o fluxo de conteúdo de uma página.
  const contentFor = (placed: Placed[]): string => {
    const parts: string[] = [];
    for (const { l, y: ly } of placed) {
      const size = l.size ?? 11;
      const font = l.bold ? "/F2" : "/F1";
      const x = MARGIN + (l.indent ?? 0);
      parts.push(`BT ${font} ${size} Tf ${x} ${ly.toFixed(1)} Td (${esc(l.text)}) Tj ET`);
    }
    return parts.join("\n");
  };

  // Objetos: 1 Catalog, 2 Pages, 3 Font Helvetica, 4 Font Helvetica-Bold, depois
  // pares (Contents, Page) por página.
  const objects: string[] = [];
  const addObj = (body: string): number => {
    objects.push(body);
    return objects.length; // número do objeto (1-indexado)
  };

  const catalogNo = 1;
  const pagesNo = 2;
  objects.push(""); // placeholder obj1
  objects.push(""); // placeholder obj2
  const fontNo = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const fontBoldNo = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");

  const pageNos: number[] = [];
  for (const placed of pages) {
    const stream = contentFor(placed);
    const contentsNo = addObj(`<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`);
    const pageNo = addObj(
      `<< /Type /Page /Parent ${pagesNo} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
        `/Resources << /Font << /F1 ${fontNo} 0 R /F2 ${fontBoldNo} 0 R >> >> /Contents ${contentsNo} 0 R >>`,
    );
    pageNos.push(pageNo);
  }

  objects[catalogNo - 1] = `<< /Type /Catalog /Pages ${pagesNo} 0 R >>`;
  objects[pagesNo - 1] = `<< /Type /Pages /Kids [${pageNos.map((n) => `${n} 0 R`).join(" ")}] /Count ${pageNos.length} >>`;

  // Serializa com a tabela xref.
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets[i] = Buffer.byteLength(out, "latin1");
    out += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length + 1}\n`;
  out += "0000000000 65535 f \n";
  for (let i = 0; i < objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogNo} 0 R >>\n`;
  out += `startxref\n${xrefOffset}\n%%EOF`;

  return Buffer.from(out, "latin1");
}
