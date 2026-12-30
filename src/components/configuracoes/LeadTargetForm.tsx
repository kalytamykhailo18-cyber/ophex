"use client";

import { useState } from "react";
import ToastForm from "@/components/ui/ToastForm";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { setLeadTarget } from "@/lib/actions/clinic-profile";

type PipeOption = { id: string; name: string; stages: { key: string; label: string }[] };

// Destino da captação de leads (spec 2 "chosen pipeline and stage"): escolhe o funil
// e a etapa em que o contato novo cai. "Funil padrão (automático)" = sem destino
// fixo; o lead cai na 1a etapa do funil padrão da empresa. A etapa depende do funil
// escolhido (segundo select só aparece quando um funil é escolhido).
export default function LeadTargetForm({
  clinicId,
  pipelines,
  currentPipelineId,
  currentStageKey,
}: {
  clinicId: string;
  pipelines: PipeOption[];
  currentPipelineId: string | null;
  currentStageKey: string | null;
}) {
  const [pipeId, setPipeId] = useState<string>(currentPipelineId ?? "");
  const current = pipelines.find((p) => p.id === pipeId);
  const [stageKey, setStageKey] = useState<string>(currentStageKey ?? "");

  function onPipeChange(id: string) {
    setPipeId(id);
    if (!id) {
      setStageKey("");
      return;
    }
    const p = pipelines.find((x) => x.id === id);
    // Mantém a etapa atual se ela existir no novo funil; senão vai para a 1a.
    const keep = p?.stages.some((s) => s.key === stageKey);
    setStageKey(keep ? stageKey : (p?.stages[0]?.key ?? ""));
  }

  return (
    <ToastForm action={setLeadTarget} className="anim-field mt-3 border-t border-border pt-3">
      <input type="hidden" name="clinicId" value={clinicId} />
      <p className="mb-1 font-medium text-muted">Onde o lead cai no funil</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-[160px] flex-1 flex-col gap-1">
          <span className="text-[11px] text-faint">Funil</span>
          <select
            name="pipelineId"
            className="select py-1.5 text-xs"
            value={pipeId}
            onChange={(e) => onPipeChange(e.target.value)}
          >
            <option value="">Funil padrão (automático)</option>
            {pipelines.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
        {pipeId ? (
          <label className="anim-field flex min-w-[160px] flex-1 flex-col gap-1">
            <span className="text-[11px] text-faint">Etapa de entrada</span>
            <select
              name="stageKey"
              className="select py-1.5 text-xs"
              value={stageKey}
              onChange={(e) => setStageKey(e.target.value)}
            >
              {(current?.stages ?? []).map((s) => (
                <option key={s.key} value={s.key}>{s.label}</option>
              ))}
            </select>
          </label>
        ) : null}
        <SubmitButton className="btn btn-xs btn-outline shrink-0" pendingLabel="Salvando...">Salvar destino</SubmitButton>
      </div>
      <p className="mt-2 text-[11px] text-faint">
        Se o funil ou a etapa escolhidos forem arquivados depois, a captação volta sozinha para o funil padrão, para o lead nunca sumir do quadro.
      </p>
    </ToastForm>
  );
}
