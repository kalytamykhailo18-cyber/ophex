// Catálogo de categorias e validações de documentos do prontuário (spec 8.6).
// O armazenamento real do arquivo é da fase de arquivos; aqui tratamos tipo,
// tamanho e categoria. "administrative" controla o que o balcão pode ver/enviar.

export type DocCategory = { name: string; administrative: boolean };

export const DOC_CATEGORIES: DocCategory[] = [
  // Clínicas (somente perfil clínico gerencia)
  { name: "Laudo", administrative: false },
  { name: "Exame de imagem", administrative: false },
  { name: "Receita", administrative: false },
  { name: "Atestado", administrative: false },
  { name: "Foto clínica", administrative: false },
  { name: "Outro (clínico)", administrative: false },
  // Administrativas (balcão pode enviar, se liberado)
  { name: "Documento de identidade", administrative: true },
  { name: "Convênio", administrative: true },
  { name: "Termo / consentimento", administrative: true },
  { name: "Financeiro", administrative: true },
  { name: "Outro (administrativo)", administrative: true },
];

export function isAdministrativeCategory(name: string): boolean {
  return DOC_CATEGORIES.find((c) => c.name === name)?.administrative ?? false;
}
export function isKnownCategory(name: string): boolean {
  return DOC_CATEGORIES.some((c) => c.name === name);
}

// Extensões aceitas e o "kind" que cada uma representa.
const EXT_KIND: Record<string, "pdf" | "image" | "text"> = {
  pdf: "pdf",
  png: "image",
  jpg: "image",
  jpeg: "image",
  webp: "image",
  gif: "image",
  txt: "text",
  doc: "text",
  docx: "text",
};
export const ALLOWED_EXTS = Object.keys(EXT_KIND);
export const MAX_DOC_KB = 20 * 1024; // 20 MB (limite simulado)

export function extensionOf(fileName: string): string {
  const m = fileName.toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : "";
}
export function kindForFile(fileName: string): "pdf" | "image" | "text" | "other" {
  return EXT_KIND[extensionOf(fileName)] ?? "other";
}
export function isAllowedFile(fileName: string): boolean {
  return ALLOWED_EXTS.includes(extensionOf(fileName));
}

export const docSourceLabel: Record<string, string> = {
  uploaded: "Enviado",
  inbox: "Recebido do paciente",
  generated: "Gerado pelo sistema",
};
export const docKindLabel: Record<string, string> = {
  pdf: "PDF",
  image: "Imagem",
  text: "Texto",
  other: "Arquivo",
};

export function formatKb(kb: number): string {
  if (kb <= 0) return "—";
  if (kb < 1024) return `${kb} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}
