// §14.4 Campos personalizados — helpers puros (sem servidor): rótulos de tipo,
// geração de chave, validação e formatação de valores em linguagem clara.
import type { CustomField } from "@/db/schema";
import { brl } from "@/lib/format";

export const FIELD_TYPES: { value: string; label: string; hint: string }[] = [
  { value: "text", label: "Texto", hint: "Uma linha de texto livre." },
  { value: "number", label: "Número", hint: "Apenas números." },
  { value: "date", label: "Data", hint: "Uma data." },
  { value: "select", label: "Lista", hint: "Escolha entre opções que você define." },
  { value: "currency", label: "Valor (R$)", hint: "Um valor em reais." },
  { value: "phone", label: "Telefone", hint: "Um número de telefone." },
];
export const fieldTypeLabel = (v: string) => FIELD_TYPES.find((t) => t.value === v)?.label ?? v;
export function isFieldType(v: string): boolean {
  return FIELD_TYPES.some((t) => t.value === v);
}

// A que registros os campos personalizados podem ser anexados (Fase 6.1). A chave
// bate com a coluna `entity` em customFields; a arquitetura aceita novos registros
// adicionando aqui (e um `setXCustomValues` na respectiva tela).
export const CUSTOM_FIELD_ENTITIES: { value: string; label: string; one: string; plural: string }[] = [
  { value: "contact", label: "Contato", one: "do contato", plural: "contatos" },
  { value: "appointment", label: "Agendamento", one: "do agendamento", plural: "agendamentos" },
];
export const DEFAULT_ENTITY = "contact";
export const isCustomFieldEntity = (v: string): boolean => CUSTOM_FIELD_ENTITIES.some((e) => e.value === v);
export const entityLabel = (v: string) => CUSTOM_FIELD_ENTITIES.find((e) => e.value === v)?.label ?? v;

// Gera uma chave estável a partir do rótulo: minúsculas, sem acento, só [a-z0-9_].
export function slugifyKey(label: string): string {
  return label
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40) || "campo";
}

// Valida um valor cru (string) contra a definição. Devolve o valor normalizado a
// guardar, ou um erro em linguagem clara. Vazio é permitido quando não obrigatório.
export function validateValue(field: CustomField, raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const v = (raw ?? "").trim();
  if (!v) {
    if (field.required) return { ok: false, error: `"${field.label}" é obrigatório.` };
    return { ok: true, value: "" };
  }
  switch (field.type) {
    case "number":
      if (!/^-?\d+([.,]\d+)?$/.test(v)) return { ok: false, error: `"${field.label}" precisa ser um número.` };
      return { ok: true, value: v.replace(",", ".") };
    case "currency": {
      const n = v.replace(/[^\d.,-]/g, "").replace(/\./g, "").replace(",", ".");
      if (!/^-?\d+(\.\d+)?$/.test(n)) return { ok: false, error: `"${field.label}" precisa ser um valor em reais.` };
      // Guarda em centavos para casar com o resto do sistema.
      return { ok: true, value: String(Math.round(parseFloat(n) * 100)) };
    }
    case "date": {
      // O shape YYYY-MM-DD não basta: new Date("2026-02-30") NÃO é NaN — rola para
      // 02/03 e o valor impossível seria aceito e guardado literalmente, divergindo
      // do que formatValue mostra (new Date rola de novo na exibição). Valida o
      // calendário com round-trip em UTC (mesmo critério de import.ts normDate):
      // rejeita 31/04, 29/02 em ano não bissexto, mês 00/13, etc.
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v);
      if (!m) return { ok: false, error: `"${field.label}" precisa ser uma data válida.` };
      const y = +m[1], mo = +m[2], d = +m[3];
      const dt = new Date(Date.UTC(y, mo - 1, d));
      if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
        return { ok: false, error: `"${field.label}" precisa ser uma data válida.` };
      }
      return { ok: true, value: v };
    }
    case "phone":
      if (v.replace(/\D/g, "").length < 8) return { ok: false, error: `"${field.label}" precisa ser um telefone válido.` };
      return { ok: true, value: v };
    case "select":
      if (!field.options.includes(v)) return { ok: false, error: `"${v}" não é uma opção de "${field.label}".` };
      return { ok: true, value: v };
    case "text":
    default:
      return { ok: true, value: v.slice(0, 500) };
  }
}

// Formata um valor guardado para exibição.
export function formatValue(field: CustomField, stored: string | undefined): string {
  if (stored === undefined || stored === "") return "—";
  switch (field.type) {
    case "currency": {
      const cents = parseInt(stored, 10);
      return Number.isNaN(cents) ? stored : brl(cents);
    }
    case "date": {
      // Valor guardado é uma DATA CIVIL "YYYY-MM-DD" sem fuso. new Date() a lê como
      // meia-noite UTC; sem fixar timeZone, formatar num fuso negativo (Brasília
      // UTC-3, caso o render rode no client) jogaria para o dia anterior — um
      // off-by-one silencioso. Fixa UTC para exibir exatamente o dia digitado,
      // independente de onde roda (§81 "converter na borda").
      const d = new Date(stored);
      return Number.isNaN(d.getTime()) ? stored : d.toLocaleDateString("pt-BR", { timeZone: "UTC" });
    }
    default:
      return stored;
  }
}

// Para preencher o input de edição a partir do valor guardado (ex.: centavos →
// reais no campo currency).
export function editValue(field: CustomField, stored: string | undefined): string {
  if (stored === undefined) return "";
  if (field.type === "currency") {
    const cents = parseInt(stored, 10);
    return Number.isNaN(cents) ? "" : (cents / 100).toFixed(2);
  }
  return stored;
}
