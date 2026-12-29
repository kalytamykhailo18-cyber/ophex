// Fase 5 §5.1 — Público (segmento) de contatos: definição pura e rótulos. A
// avaliação ao vivo contra o banco vive em lib/segments-server (precisa do db).
// Um público é descrito por critérios combinados em E (todos precisam casar);
// listas internas de um critério valem em OU (qualquer etapa da lista serve).

export type ConsentValue = "unknown" | "granted" | "withdrawn";
export type PayerValue = "private" | "insurance";

// Teto de avaliação de um público: quantos contatos no máximo contam/entram num
// disparo. É o "todos" prático de uma clínica. Usado pelo disparo real
// (automation/campaigns), pelas prévias de alcance (campanhas, nova campanha) e
// pela prévia do construtor (actions/segments) — e é o default de evaluateSegment,
// para que nenhuma tela subconte o alcance por esquecer de passar o limite (foi a
// causa de uma prévia/diálogo de confirmação mostrarem menos do que o disparo
// alcançaria). Um valor menor só é passado de propósito.
export const SEGMENT_MAX = 100000;

export type SegmentDef = {
  // patients.stage ∈ stages (qualquer)
  stages?: string[];
  // tem QUALQUER uma destas etiquetas
  tagIds?: string[];
  // patients.source ∈ sources (qualquer)
  sources?: string[];
  // estado de consentimento LGPD/marketing ∈ consent (qualquer)
  consent?: ConsentValue[];
  // particular x convênio
  payerType?: PayerValue[];
  // última consulta atendida: vista nos últimos N dias, OU não vista há N+ dias
  lastVisit?: { op: "within" | "notwithin"; days: number };
  // campo personalizado: custom_values[key] comparado a value
  customField?: { key: string; op: "is" | "is_not" | "contains"; value: string };
  // exige canal de contato disponível (telefone p/ WhatsApp, e-mail p/ e-mail)
  requireChannel?: "whatsapp" | "email";
  // aniversariantes: do mês corrente (campanha de mês) ou do dia (fuso da clínica)
  birthday?: "this_month" | "today";
};

export const BIRTHDAY_LABEL: Record<NonNullable<SegmentDef["birthday"]>, string> = {
  this_month: "Aniversariantes do mês",
  today: "Aniversariantes de hoje",
};

export const CONSENT_LABEL: Record<ConsentValue, string> = {
  unknown: "Sem registro",
  granted: "Consentimento dado",
  withdrawn: "Descadastrado",
};

export const PAYER_LABEL: Record<PayerValue, string> = {
  private: "Particular",
  insurance: "Convênio",
};

// Um público está "vazio de critérios" quando nada o restringe — evita disparar
// para a base inteira sem querer. A UI e o servidor tratam isso como inválido.
export function isEmptyDef(def: SegmentDef): boolean {
  return (
    !def.stages?.length &&
    !def.tagIds?.length &&
    !def.sources?.length &&
    !def.consent?.length &&
    !def.payerType?.length &&
    !def.lastVisit &&
    !def.customField?.key &&
    !def.requireChannel &&
    !def.birthday
  );
}

// Normaliza/valida um objeto cru (vindo do formulário ou do banco) em SegmentDef,
// descartando o que não reconhece — nunca confia em dado solto.
export function sanitizeDef(raw: unknown): SegmentDef {
  const r = (raw ?? {}) as Record<string, unknown>;
  const strArr = (v: unknown): string[] | undefined => {
    if (!Array.isArray(v)) return undefined;
    const out = v.map(String).map((s) => s.trim()).filter(Boolean);
    return out.length ? [...new Set(out)] : undefined;
  };
  const def: SegmentDef = {};
  const stages = strArr(r.stages);
  if (stages) def.stages = stages;
  const tagIds = strArr(r.tagIds);
  if (tagIds) def.tagIds = tagIds;
  const sources = strArr(r.sources);
  if (sources) def.sources = sources;
  const consent = strArr(r.consent)?.filter((c): c is ConsentValue => c === "unknown" || c === "granted" || c === "withdrawn");
  if (consent?.length) def.consent = consent;
  const payer = strArr(r.payerType)?.filter((p): p is PayerValue => p === "private" || p === "insurance");
  if (payer?.length) def.payerType = payer;
  const lv = r.lastVisit as { op?: unknown; days?: unknown } | undefined;
  if (lv && (lv.op === "within" || lv.op === "notwithin")) {
    const days = Math.trunc(Number(lv.days));
    if (Number.isFinite(days) && days > 0 && days <= 3650) def.lastVisit = { op: lv.op, days };
  }
  const cf = r.customField as { key?: unknown; op?: unknown; value?: unknown } | undefined;
  if (cf && typeof cf.key === "string" && cf.key.trim()) {
    const op = cf.op === "is_not" || cf.op === "contains" ? cf.op : "is";
    def.customField = { key: cf.key.trim(), op, value: String(cf.value ?? "").trim() };
  }
  if (r.requireChannel === "whatsapp" || r.requireChannel === "email") def.requireChannel = r.requireChannel;
  if (r.birthday === "this_month" || r.birthday === "today") def.birthday = r.birthday;
  return def;
}
