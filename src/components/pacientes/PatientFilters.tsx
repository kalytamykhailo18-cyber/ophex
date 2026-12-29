"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Spinner } from "@/components/ui/SubmitButton";

/**
 * Search + stage filter for the patient list. Debounced text search by name or
 * phone, and a stage dropdown. Updates the URL query so the server re-queries.
 * As etapas vêm do funil padrão configurado (§14.4).
 */
export default function PatientFilters({
  q,
  stage,
  stageOptions,
  owner,
  ownerOptions,
}: {
  q: string;
  stage: string;
  stageOptions: { value: string; label: string }[];
  owner: string;
  ownerOptions: { value: string; label: string }[];
}) {
  const router = useRouter();
  const [text, setText] = useState(q);
  const first = useRef(true);
  const [pending, startTransition] = useTransition();

  // Monta a URL preservando os três filtros; `over` troca um deles.
  function go(over: { q?: string; stage?: string; owner?: string }) {
    const nextQ = over.q ?? text;
    const nextStage = over.stage ?? stage;
    const nextOwner = over.owner ?? owner;
    const params = new URLSearchParams();
    if (nextQ.trim()) params.set("q", nextQ.trim());
    if (nextStage) params.set("stage", nextStage);
    if (nextOwner) params.set("owner", nextOwner);
    const qs = params.toString();
    startTransition(() => router.push(qs ? `/pacientes?${qs}` : "/pacientes"));
  }

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => go({ q: text }), 300);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" aria-busy={pending} data-patient-filters>
      <input
        type="search"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Buscar por nome, telefone ou e-mail"
        className="input max-w-xs"
        aria-label="Buscar paciente"
      />
      <select value={stage} disabled={pending} onChange={(e) => go({ stage: e.target.value })} className="select w-auto" aria-label="Filtrar por etapa">
        <option value="">Todas as etapas</option>
        {stageOptions.map((s) => (
          <option key={s.value} value={s.value}>
            {s.label}
          </option>
        ))}
      </select>
      <select value={owner} disabled={pending} onChange={(e) => go({ owner: e.target.value })} className="select w-auto" aria-label="Filtrar por responsável" data-owner-filter>
        <option value="">Todos os responsáveis</option>
        <option value="none">Sem responsável</option>
        {ownerOptions.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {q || stage || owner ? (
        <button
          type="button"
          onClick={() => { setText(""); go({ q: "", stage: "", owner: "" }); }}
          disabled={pending}
          className="btn btn-sm btn-ghost anim-field"
          data-patient-filters-clear
        >
          Limpar
        </button>
      ) : null}
      {pending ? (
        <span className="flex items-center gap-1.5 text-xs text-muted anim-field" role="status" data-patient-filters-pending>
          <Spinner /> Atualizando…
        </span>
      ) : null}
    </div>
  );
}
