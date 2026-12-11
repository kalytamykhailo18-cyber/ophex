// Mapeia um nome de arquivo para o tipo de mídia de WhatsApp e o MIME. Null = tipo
// não suportado. Segue a mesma convenção do resto do app: o arquivo é tratado
// por metadados (nome/tamanho/MIME), guardados por inquilino.
export type WaMediaKind = "image" | "audio" | "document";

const IMAGE = new Set(["jpg", "jpeg", "png", "webp", "gif"]);
const AUDIO = new Set(["ogg", "mp3", "m4a", "wav", "aac", "opus"]);
const DOC = new Set(["pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "txt", "csv"]);

const MIME: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  ogg: "audio/ogg", mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", aac: "audio/aac", opus: "audio/ogg",
  pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  txt: "text/plain", csv: "text/csv",
};

// Tamanho máximo por anexo (igual ao limite de documentos: 20 MB).
export const MAX_MEDIA_KB = 20 * 1024;

export function waMediaFor(fileName: string): { kind: WaMediaKind; mimeType: string } | null {
  const ext = fileName.trim().toLowerCase().split(".").pop() ?? "";
  if (!ext) return null;
  const mimeType = MIME[ext] ?? "application/octet-stream";
  if (IMAGE.has(ext)) return { kind: "image", mimeType };
  if (AUDIO.has(ext)) return { kind: "audio", mimeType };
  if (DOC.has(ext)) return { kind: "document", mimeType };
  return null;
}

// Caminho de armazenamento por inquilino (referência; os bytes são tratados pelo
// módulo de arquivos, como no resto do app).
export function tenantMediaPath(companyId: string, id: string, fileName: string): string {
  const safe = fileName.trim().replace(/[^\w.\-]+/g, "_");
  return `/arquivos/${companyId}/whatsapp/${id}/${safe}`;
}
