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

// Escapa os caracteres especiais de string literal do PDF.
const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[\r\n]+/g, " ");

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
