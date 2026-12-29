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

// Marcadores preenchidos automaticamente ao emitir (exatos, sensível a maiúsc.).
// renderTemplate e a classificação da UI usam a MESMA lista, para a dica na tela
// bater com o que o motor de fato substitui.
export const KNOWN_DOC_MARKERS = ["paciente", "data", "profissional", "clinica"] as const;
const DOC_MARKER_RE = /\{\{\s*(\w+)\s*\}\}/g;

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
  // Object.hasOwn (não `key in map`): `in` anda na cadeia de protótipo, então um
  // marcador {{constructor}}/{{toString}}/{{valueOf}}/{{__proto__}} (todos casam \w+)
  // era tido como reconhecido e substituído pelo membro de Object.prototype (código
  // da função / "[object Object]") em vez de preservado. Isso também divergia de
  // classifyDocMarkers (usa Set.has), quebrando a promessa de que a dica na tela bate
  // com o que o motor substitui. Só chave PRÓPRIA conta como marcador conhecido.
  return body.replace(DOC_MARKER_RE, (full, key) => (Object.hasOwn(map, key) ? map[key] : full));
}

// Classifica os marcadores {{...}} do corpo em reconhecidos (preenchidos sozinhos)
// e manuais (mantidos literais). Pura — serve à dica ao vivo no editor. Preserva
// a ordem de aparição e remove duplicatas.
export function classifyDocMarkers(body: string): { recognized: string[]; manual: string[] } {
  const known = new Set<string>(KNOWN_DOC_MARKERS);
  const recognized: string[] = [];
  const manual: string[] = [];
  const seenR = new Set<string>();
  const seenM = new Set<string>();
  let m: RegExpExecArray | null;
  const re = new RegExp(DOC_MARKER_RE.source, "g");
  while ((m = re.exec(body ?? "")) !== null) {
    const key = m[1];
    if (known.has(key)) {
      if (!seenR.has(key)) { seenR.add(key); recognized.push(key); }
    } else if (!seenM.has(key)) {
      seenM.add(key);
      manual.push(key);
    }
  }
  return { recognized, manual };
}
