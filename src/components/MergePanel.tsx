"use client";

import { useActionState, useEffect, useId, useRef, useState } from "react";
import { mergePatients, type PatientState } from "@/lib/actions/patients";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";

// Merge a duplicate contact into this one (the survivor). The duplicate's whole
// history moves here and the duplicate record is removed. Management only.
export default function MergePanel({
  survivorId,
  survivorName,
  candidates,
  intro,
  preselectFirst = false,
}: {
  survivorId: string;
  survivorName: string;
  candidates: { id: string; name: string }[];
  // Rótulo do seletor (o indicador de duplicados usa um texto próprio).
  intro?: string;
  // Já seleciona o primeiro candidato (usado pelo indicador de possíveis
  // duplicados, onde a lista já é a sugestão de quem parece ser a mesma pessoa).
  preselectFirst?: boolean;
}) {
  const [state, action, pending] = useActionState<PatientState, FormData>(mergePatients, undefined);
  const [confirming, setConfirming] = useState(false);
  const [dupId, setDupId] = useState(preselectFirst && candidates[0] ? candidates[0].id : "");
  const selectId = useId();
  const toast = useToast();
  const lastShown = useRef<PatientState>(undefined);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success("Contatos mesclados.");
      setConfirming(false);
      setDupId("");
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, toast]);

  const dupName = candidates.find((c) => c.id === dupId)?.name ?? "";

  if (candidates.length === 0) {
    return <p className="text-sm text-muted">Nenhum outro contato disponível para mesclar.</p>;
  }

  return (
    <form action={action} className="space-y-3">
      <input type="hidden" name="survivorId" value={survivorId} />
      <input type="hidden" name="duplicateId" value={dupId} />
      <div>
        <label htmlFor={selectId} className="label">{intro ?? "Mesclar um duplicado neste contato"}</label>
        <select
          id={selectId}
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

      {dupId && !confirming ? (
        <button type="button" onClick={() => setConfirming(true)} className="btn btn-sm btn-outline">
          Mesclar...
        </button>
      ) : null}

      {dupId && confirming ? (
        <div className="anim-field rounded-lg border border-danger/30 bg-danger-50 p-3">
          <p className="text-sm text-ink">
            Mesclar <strong>{dupName}</strong> em <strong>{survivorName}</strong>? Todo o histórico de {dupName} passa
            para este contato e o registro de {dupName} é removido. Esta ação não pode ser desfeita.
          </p>
          <div className="mt-2 flex gap-2">
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Mesclando...">Confirmar mesclagem</SubmitButton>
            <button type="button" onClick={() => setConfirming(false)} disabled={pending} className="btn btn-sm btn-outline">
              Cancelar
            </button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
