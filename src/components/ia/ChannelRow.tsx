"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { MODES, modeByKey, type Target } from "@/lib/ai-channels";
import { saveChannelAssignment } from "@/lib/actions/ai-channels";
import type { AiChannelMode, AiUsageChannel } from "@/db/schema";

type CellValue = { mode: AiChannelMode; agentId: string | null; flowId: string | null };

function SaveButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="btn btn-sm btn-primary" disabled={pending}>
      {pending ? "Salvando…" : "Salvar canal"}
    </button>
  );
}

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
    <div className="rounded-lg border border-black/10 p-3">
      <p className="mb-2 text-xs font-medium opacity-70">{label}</p>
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
      <p className="mt-1 text-xs opacity-55">{def?.hint}</p>

      {def?.needsAgent && (
        <select name={`${prefix}AgentId`} defaultValue={value.agentId ?? ""} className="input input-sm mt-2 w-full" aria-label={`Agente — ${label}`}>
          <option value="">— escolha um agente —</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>{a.name}{a.published ? "" : " (rascunho)"}</option>
          ))}
        </select>
      )}
      {def?.needsFlow && (
        <select name={`${prefix}FlowId`} defaultValue={value.flowId ?? ""} className="input input-sm mt-2 w-full" aria-label={`Fluxo — ${label}`}>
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
  return (
    <form action={saveChannelAssignment} className="card p-4">
      <input type="hidden" name="channel" value={channel} />
      <div className="mb-3 flex items-center justify-between gap-3">
        <h3 className="font-medium">{channelLabel}</h3>
        <SaveButton />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <WindowControls windowKey="business" label="Horário comercial" value={business} agents={agents} flows={flows} />
        <WindowControls windowKey="after" label="Fora do horário" value={after} agents={agents} flows={flows} />
      </div>
    </form>
  );
}
