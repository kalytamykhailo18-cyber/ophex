import "server-only";

/**
 * IA clínica-ciente (Fase 3 §9). Em DEV não há visão computacional nem LLM, então
 * a interpretação de anexos é DELIBERADAMENTE honesta: identifica o tipo provável
 * do exame pelo nome/categoria, organiza o que dá para dizer e deixa MUITO claro
 * que não leu valores e que a leitura clínica é do humano. Nunca devolve um
 * diagnóstico nem uma decisão — é apoio à revisão, como manda a especificação.
 */

export type AttachmentInterpretation = {
  fileName: string;
  kind: string;
  probableType: string;
  summary: string;
  observations: string[];
  confidence: "baixa" | "média" | "alta";
  confidenceNote: string;
  needsHumanReview: true;
};

// Pistas no nome do arquivo → rótulo do tipo provável de exame/documento.
const HINTS: { re: RegExp; label: string }[] = [
  { re: /(hemograma|hemacias|leucocit|plaquet)/i, label: "hemograma / exame laboratorial" },
  { re: /(glicose|glicemia|colesterol|triglic|ureia|creatinina|tsh|lipid)/i, label: "exame laboratorial (bioquímica)" },
  { re: /(raio.?x|rx|radiografia)/i, label: "radiografia (imagem)" },
  { re: /(resson|rm\b|mri)/i, label: "ressonância magnética (imagem)" },
  { re: /(tomograf|tc\b|ct\b)/i, label: "tomografia (imagem)" },
  { re: /(ultrassom|ultra.?som|usg|eco)/i, label: "ultrassonografia (imagem)" },
  { re: /(eletrocardio|ecg|ekg)/i, label: "eletrocardiograma" },
  { re: /(laudo)/i, label: "laudo" },
  { re: /(receita|prescri)/i, label: "receita / prescrição" },
  { re: /(atestado)/i, label: "atestado" },
  { re: /(convenio|convênio|carteir)/i, label: "documento de convênio" },
  { re: /(identidade|rg\b|cpf|cnh)/i, label: "documento de identidade" },
];

export function interpretAttachment(doc: {
  fileName: string;
  category: string;
  note: string | null;
  kind: string;
}): AttachmentInterpretation {
  const hint = HINTS.find((h) => h.re.test(doc.fileName) || h.re.test(doc.category));
  const probableType = hint?.label ?? (doc.category || "documento");
  const isImage = doc.kind === "image";
  const isPdf = doc.kind === "pdf";

  const observations: string[] = [];
  observations.push(`Arquivo "${doc.fileName}" categorizado como "${doc.category}".`);
  observations.push(`Tipo provável: ${probableType}.`);
  if (isImage) observations.push("É uma imagem; a leitura de achados depende de um profissional (não há leitura automática de imagem aqui).");
  if (isPdf) observations.push("É um PDF; valores e laudo precisam ser lidos por um profissional.");
  if (doc.note) observations.push(`Observação no anexo: ${doc.note}`);

  const summary =
    `Pré-triagem do anexo (${probableType}). ` +
    "Este resumo apenas organiza o anexo para agilizar a revisão humana: não foram lidos valores, imagens ou laudos, " +
    "e nenhum achado ou diagnóstico é afirmado. Um profissional deve abrir o arquivo e fazer a leitura clínica.";

  return {
    fileName: doc.fileName,
    kind: doc.kind,
    probableType,
    summary,
    observations,
    // Em DEV, sem visão/LLM, a confiança é sempre baixa — e dito abertamente.
    confidence: "baixa",
    confidenceNote:
      "Confiança baixa: identificação feita só pelo nome/categoria do arquivo, sem ler o conteúdo. " +
      "Não use como leitura clínica; serve apenas para encaminhar à pessoa certa.",
    needsHumanReview: true,
  };
}

/**
 * §9.2 — Portão de envio de documento ao paciente. A IA (ou o balcão) só envia um
 * documento ao paciente depois que o backend confere: (1) o documento é do próprio
 * paciente e do inquilino; (2) não foi excluído; (3) é administrativo — conteúdo
 * clínico nunca é empurrado ao paciente por este caminho; (4) o contato consentiu
 * em receber (consentStatus = "granted"). Qualquer falha devolve um motivo
 * específico, nunca um "enviado" falso.
 */
export type SendGateInput = {
  docPatientId: string;
  targetPatientId: string;
  administrative: boolean;
  deletedAt: Date | null;
  consentStatus: string;
};
export type SendGateResult = { ok: boolean; reason?: string };

export function canSendDocumentToPatient(input: SendGateInput): SendGateResult {
  if (input.docPatientId !== input.targetPatientId) return { ok: false, reason: "O documento não pertence a este contato." };
  if (input.deletedAt) return { ok: false, reason: "O documento foi excluído e não pode ser enviado." };
  if (!input.administrative) return { ok: false, reason: "Documento clínico não é enviado ao paciente por este canal." };
  if (input.consentStatus !== "granted") return { ok: false, reason: "O contato não consentiu em receber documentos." };
  return { ok: true };
}
