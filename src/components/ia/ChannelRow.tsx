"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { MODES, modeByKey, type Target } from "@/lib/ai-channels";
import { saveChannelAssignment } from "@/lib/actions/ai-channels";
import { idleResult } from "@/lib/form-result";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useToast } from "@/components/ui/Toast";
import type { AiChannelMode, AiUsageChannel } from "@/db/schema";

type CellValue = { mode: AiChannelMode; agentId: string | null; flowId: string | null };

function WindowControls({
  windowKey,
  label,
  value,
  agents,
  flows,
}: {
  windowKey: "business" | "after";
  label: string;
  value: CellValue;
  agents: Target[];
  flows: Target[];
}) {
  const [mode, setMode] = useState<AiChannelMode>(value.mode);
  const prefix = windowKey; // businessMode / afterMode ...
  const def = modeByKey[mode];

  return (
    <div className="rounded-lg border border-line bg-surface-2/40 p-3">
      <p className="mb-2 text-xs font-medium text-muted">{label}</p>
      <select
        name={`${prefix}Mode`}
        value={mode}
        onChange={(e) => setMode(e.target.value as AiChannelMode)}
        className="input input-sm w-full"
        aria-label={`Modo — ${label}`}
      >
        {MODES.map((m) => (
          <option key={m.key} value={m.key}>{m.label}</option>
        ))}
      </select>
      <p className="mt-1 text-xs text-faint">{def?.hint}</p>

      {def?.needsAgent && (
        <select name={`${prefix}AgentId`} required defaultValue={value.agentId ?? ""} className="input input-sm mt-2 w-full" aria-label={`Agente — ${label}`}>
          <option value="">— escolha um agente —</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>{a.name}{a.published ? "" : " (rascunho)"}</option>
          ))}
        </select>
      )}
      {def?.needsFlow && (
        <select name={`${prefix}FlowId`} required defaultValue={value.flowId ?? ""} className="input input-sm mt-2 w-full" aria-label={`Fluxo — ${label}`}>
          <option value="">— escolha um fluxo —</option>
          {flows.map((f) => (
            <option key={f.id} value={f.id}>{f.name}{f.published ? "" : " (rascunho)"}</option>
          ))}
        </select>
      )}
    </div>
  );
}

export default function ChannelRow({
  channel,
  channelLabel,
  agents,
  flows,
  business,
  after,
}: {
  channel: AiUsageChannel;
  channelLabel: string;
  agents: Target[];
  flows: Target[];
  business: CellValue;
  after: CellValue;
}) {
  const toast = useToast();
  const [state, formAction] = useActionState(saveChannelAssignment, idleResult);
  const lastShown = useRef(idleResult);

  useEffect(() => {
    if (state === lastShown.current || state.idle) return;
    lastShown.current = state;
    if (state.ok) toast.success(state.message);
    else if (state.message) toast.error(state.message);
  }, [state, toast]);

  return (
    <form action={formAction} className="card p-4">
      <input type="hidden" name="channel" value={channel} />
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="font-medium">{channelLabel}</h3>
        <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando…">
          Salvar canal
        </SubmitButton>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <WindowControls windowKey="business" label="Horário comercial" value={business} agents={agents} flows={flows} />
        <WindowControls windowKey="after" label="Fora do horário" value={after} agents={agents} flows={flows} />
      </div>
    </form>
  );
}
