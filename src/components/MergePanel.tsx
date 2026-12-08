"use client";

import { useActionState, useState } from "react";
import { mergePatients, type PatientState } from "@/lib/actions/patients";
import { IconCheck } from "@/components/icons";

// Merge a duplicate contact into this one (the survivor). The duplicate's whole
// history moves here and the duplicate record is removed. Management only.
export default function MergePanel({
  survivorId,
  survivorName,
  candidates,
}: {
  survivorId: string;
  survivorName: string;
  candidates: { id: string; name: string }[];
}) {
  const [state, action, pending] = useActionState<PatientState, FormData>(mergePatients, undefined);
  const [confirming, setConfirming] = useState(false);
  const [dupId, setDupId] = useState("");

  const dupName = candidates.find((c) => c.id === dupId)?.name ?? "";

  if (candidates.length === 0) {
    return <p className="text-sm text-muted">Nenhum outro contato disponível para mesclar.</p>;
  }

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="survivorId" value={survivorId} />
      <input type="hidden" name="duplicateId" value={dupId} />
      <div>
        <label htmlFor="merge-dup" className="label">Mesclar um duplicado neste contato</label>
        <select
          id="merge-dup"
          value={dupId}
          onChange={(e) => {
            setDupId(e.target.value);
            setConfirming(false);
          }}
          className="select"
        >
          <option value="">Selecione o contato duplicado...</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>{c.name}</option>
          ))}
        </select>
      </div>

      {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      {state?.ok ? (
        <p className="flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success">
          <IconCheck className="h-4 w-4" /> Contatos mesclados.
        </p>
      ) : null}

      {dupId && !confirming ? (
        <button type="button" onClick={() => setConfirming(true)} className="btn btn-sm btn-outline">
          Mesclar...
        </button>
      ) : null}

      {dupId && confirming ? (
        <div className="rounded-lg border border-danger-100 bg-danger-50 p-3">
          <p className="text-sm text-ink">
            Mesclar <strong>{dupName}</strong> em <strong>{survivorName}</strong>? Todo o histórico de {dupName} passa
            para este contato e o registro de {dupName} é removido. Esta ação não pode ser desfeita.
          </p>
          <div className="mt-2 flex gap-2">
            <button type="submit" disabled={pending} className="btn btn-sm btn-primary">
              {pending ? "Mesclando..." : "Confirmar mesclagem"}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={pending} className="btn btn-sm btn-outline">
              Cancelar
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
