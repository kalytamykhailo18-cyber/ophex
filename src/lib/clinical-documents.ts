// Documentos clínicos (Fase 7 §4.4): tipos e renderização de marcadores.

export type DocKind = "certificate" | "declaration" | "report" | "other";

export const docKindLabel: Record<DocKind, string> = {
  certificate: "Atestado",
  declaration: "Declaração",
  report: "Relatório",
  other: "Outro",
};

export const docStatusLabel: Record<string, string> = {
  issued: "Emitido",
  signature_pending: "Assinatura pendente",
  signed: "Assinado",
  signature_failed: "Falha na assinatura",
  cancelled: "Cancelado",
};
export const docStatusBadge: Record<string, string> = {
  issued: "badge-muted",
  signature_pending: "badge-warn",
  signed: "badge-success",
  signature_failed: "badge-danger",
  cancelled: "badge-danger",
};

// Preenche os marcadores do modelo com os dados do contexto. Marcadores livres
// que o modelo use e não estejam no contexto são mantidos para o profissional
// completar no texto antes de emitir.
export function renderTemplate(body: string, ctx: { paciente?: string; data?: string; profissional?: string; clinica?: string }): string {
  const map: Record<string, string> = {
    paciente: ctx.paciente ?? "",
    data: ctx.data ?? "",
    profissional: ctx.profissional ?? "",
    clinica: ctx.clinica ?? "",
  };
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (full, key) => (key in map ? map[key] : full));
}
