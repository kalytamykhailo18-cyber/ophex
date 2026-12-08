// Sinais vitais do template do atendimento (spec 8.2). Cada campo tem rótulo,
// unidade e faixa de normalidade; o editor destaca valores fora da faixa.
// As faixas são de adulto e servem de padrão — a configuração por especialidade
// (spec 8.8) poderá sobrepô-las depois.

export type VitalField = {
  key: string;
  label: string;
  unit: string;
  min?: number;
  max?: number;
  step?: string;
};

export const VITAL_FIELDS: VitalField[] = [
  { key: "weight", label: "Peso", unit: "kg", step: "0.1" },
  { key: "height", label: "Altura", unit: "cm", step: "0.1" },
  { key: "bpSys", label: "PA sistólica", unit: "mmHg", min: 90, max: 140 },
  { key: "bpDia", label: "PA diastólica", unit: "mmHg", min: 60, max: 90 },
  { key: "hr", label: "Freq. cardíaca", unit: "bpm", min: 60, max: 100 },
  { key: "rr", label: "Freq. respiratória", unit: "irpm", min: 12, max: 20 },
  { key: "temp", label: "Temperatura", unit: "°C", min: 35.5, max: 37.5, step: "0.1" },
  { key: "spo2", label: "SpO₂", unit: "%", min: 90, max: 100 },
];

// Converte um valor digitado para número (aceita vírgula decimal pt-BR).
export function parseVital(raw: string | undefined | null): number | null {
  if (raw == null) return null;
  const s = String(raw).trim().replace(",", ".");
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Diz se um valor está fora da faixa de normalidade do campo (para destaque).
export function isOutOfRange(field: VitalField, raw: string | undefined | null): boolean {
  const n = parseVital(raw);
  if (n == null) return false;
  if (field.min != null && n < field.min) return true;
  if (field.max != null && n > field.max) return true;
  return false;
}

// Resumo textual dos vitais preenchidos, para a linha do tempo.
export function vitalsSummary(vitals: Record<string, string> | null | undefined): string {
  if (!vitals) return "";
  const parts: string[] = [];
  for (const f of VITAL_FIELDS) {
    const v = vitals[f.key];
    if (v && String(v).trim()) parts.push(`${f.label} ${v}${f.unit ? ` ${f.unit}` : ""}`);
  }
  return parts.join(" · ");
}
