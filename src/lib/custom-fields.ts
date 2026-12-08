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
    case "date":
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(new Date(v).getTime())) return { ok: false, error: `"${field.label}" precisa ser uma data válida.` };
      return { ok: true, value: v };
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
      const d = new Date(stored);
      return Number.isNaN(d.getTime()) ? stored : d.toLocaleDateString("pt-BR");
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
