"use client";

import { ALL_CAPABILITIES, CAPABILITY_LABELS } from "@/lib/rbac";

// Grade de permissões reutilizada na criação e na edição de papéis. Emite um
// checkbox name="cap" por capacidade; o servidor lê formData.getAll("cap").
// `allowed` limita quais permissões aparecem às que o ator pode conceder (teto de
// privilégio, espelhando grantableCapabilities no servidor). Permissões já marcadas
// que o ator não pode conceder (ex.: herdadas de um papel do dono) continuam
// visíveis para não desaparecerem na edição. Ausente = todas (compatibilidade).
export default function CapabilityPicker({ selected, allowed }: { selected: string[]; allowed?: string[] }) {
  const set = new Set(selected);
  const grant = allowed ? new Set([...allowed, ...selected]) : null;
  const visible = grant ? ALL_CAPABILITIES.filter((c) => grant.has(c)) : ALL_CAPABILITIES;
  return (
    <fieldset className="space-y-2">
      <legend className="label">Permissões do papel</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {visible.map((c) => (
          <label
            key={c}
            className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line p-3 transition-colors hover:bg-surface-2 has-[:checked]:border-[1.5px] has-[:checked]:border-brand has-[:checked]:bg-brand-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-brand"
          >
            <input
              type="checkbox"
              name="cap"
              value={c}
              defaultChecked={set.has(c)}
              className="mt-0.5 h-4 w-4 accent-brand"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-ink">{CAPABILITY_LABELS[c].title}</span>
              <span className="block text-xs text-faint">{CAPABILITY_LABELS[c].hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
