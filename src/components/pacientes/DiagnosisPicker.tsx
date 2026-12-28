"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { addDiagnosis } from "@/lib/actions/encounters";
import { searchCid10, type Cid10 } from "@/lib/cid10";

// Seletor de CID-10 com busca (spec 8.2). Casa por código ou descrição; ao
// escolher, grava o diagnóstico e pode vinculá-lo à lista de problemas.
export default function DiagnosisPicker({ encounterId }: { encounterId: string }) {
  const [state, action, pending] = useActionState(addDiagnosis, undefined);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Cid10 | null>(null);
  const [toProblem, setToProblem] = useState(true);
  const results = query.trim() && !picked ? searchCid10(query) : [];

  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) {
      setQuery("");
      setPicked(null);
    }
  }, [state]);

  return (
    <div className="space-y-2">
      <label className="label">Diagnóstico (CID-10)</label>
      <input
        value={picked ? `${picked.code} — ${picked.label}` : query}
        onChange={(e) => {
          setPicked(null);
          setQuery(e.target.value);
        }}
        placeholder="Buscar por código ou descrição (ex.: M54 ou lombar)"
        className="input"
      />
      {results.length > 0 ? (
        <ul className="max-h-48 overflow-auto rounded-lg border border-line">
          {results.map((r) => (
            <li key={r.code}>
              <button
                type="button"
                onClick={() => {
                  setPicked(r);
                  setQuery("");
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
              >
                <span className="badge badge-muted">{r.code}</span>
                <span className="text-ink">{r.label}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}

      {picked ? (
        <form ref={formRef} action={action} className="space-y-2">
          <input type="hidden" name="id" value={encounterId} />
          <input type="hidden" name="code" value={picked.code} />
          <label className="flex items-center gap-2 text-sm text-muted">
            <input type="checkbox" name="toProblemList" value="1" checked={toProblem} onChange={(e) => setToProblem(e.target.checked)} className="h-4 w-4 rounded border-line-strong" />
            Adicionar também à lista de problemas
          </label>
          <button type="submit" disabled={pending} className="btn btn-sm btn-primary">
            {pending ? "Adicionando..." : `Adicionar ${picked.code}`}
          </button>
        </form>
      ) : null}

      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
    </div>
  );
}
