"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * Search + stage filter for the patient list. Debounced text search by name or
 * phone, and a stage dropdown. Updates the URL query so the server re-queries.
 * As etapas vêm do funil padrão configurado (§14.4).
 */
export default function PatientFilters({ q, stage, stageOptions }: { q: string; stage: string; stageOptions: { value: string; label: string }[] }) {
  const router = useRouter();
  const [text, setText] = useState(q);
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => {
      const params = new URLSearchParams();
      if (text.trim()) params.set("q", text.trim());
      if (stage) params.set("stage", stage);
      const qs = params.toString();
      router.push(qs ? `/pacientes?${qs}` : "/pacientes");
    }, 300);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  function onStage(value: string) {
    const params = new URLSearchParams();
    if (text.trim()) params.set("q", text.trim());
    if (value) params.set("stage", value);
    const qs = params.toString();
    router.push(qs ? `/pacientes?${qs}` : "/pacientes");
  }

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      <input
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Buscar por nome, telefone ou e-mail"
        className="input max-w-xs"
        aria-label="Buscar paciente"
      />
      <select value={stage} onChange={(e) => onStage(e.target.value)} className="select w-auto" aria-label="Filtrar por etapa">
        <option value="">Todas as etapas</option>
        {stageOptions.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
    </div>
  );
}
