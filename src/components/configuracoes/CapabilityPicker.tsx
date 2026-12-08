"use client";

import { ALL_CAPABILITIES, CAPABILITY_LABELS } from "@/lib/rbac";

// Grade de permissões reutilizada na criação e na edição de papéis. Emite um
// checkbox name="cap" por capacidade; o servidor lê formData.getAll("cap").
export default function CapabilityPicker({ selected }: { selected: string[] }) {
  const set = new Set(selected);
  return (
    <fieldset className="space-y-2">
      <legend className="label">Permissões do papel</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        {ALL_CAPABILITIES.map((c) => (
          <label
            key={c}
            className="flex cursor-pointer items-start gap-2.5 rounded-xl border border-line p-3 hover:bg-surface-2"
          >
            <input
              type="checkbox"
              name="cap"
              value={c}
              defaultChecked={set.has(c)}
              className="mt-0.5 h-4 w-4 accent-[var(--brand)]"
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
