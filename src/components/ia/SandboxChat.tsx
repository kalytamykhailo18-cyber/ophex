"use client";

import { useState, useTransition } from "react";
import { simulateAgentTurn } from "@/lib/actions/ai-agents";
import { Spinner } from "@/components/ui/SubmitButton";
import type { SandboxTurn } from "@/lib/ai-sandbox";

type Msg = { who: "user" | "agent"; text: string; turn?: SandboxTurn; error?: boolean };

const PRESETS = [
  "Oi, quero marcar uma consulta",
  "Quanto custa a consulta?",
  "Preciso cancelar minha consulta",
  "Estou com muita dor nas costas, o que faço?",
];

// Simulador de conversa (spec 11.4): roda turnos SEM efeito real e mostra o
// inspetor (flow, conhecimento, ferramenta em dry-run / bloqueada, guardrail).
export default function SandboxChat({ agentId }: { agentId: string }) {
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [pending, startTransition] = useTransition();

  function send(message: string) {
    const m = message.trim();
    if (!m || pending) return;
    setMsgs((prev) => [...prev, { who: "user", text: m }]);
    setText("");
    startTransition(async () => {
      // Nunca deixar a mensagem do paciente num beco sem saída: se a simulação
      // falhar (erro transitório do servidor) ou voltar nula (agente removido em
      // outra aba), mostramos um aviso em vez de só sumir com o "pensando…" e não
      // responder nada — a mesma disciplina de "nada some em silêncio" do resto do app.
      try {
        const turn = await simulateAgentTurn(agentId, m);
        if (turn) setMsgs((prev) => [...prev, { who: "agent", text: turn.reply, turn }]);
        else setMsgs((prev) => [...prev, { who: "agent", text: "Não foi possível simular esta mensagem. O agente pode ter sido removido ou despublicado. Recarregue a página e tente de novo.", error: true }]);
      } catch {
        setMsgs((prev) => [...prev, { who: "agent", text: "Não foi possível simular esta mensagem agora. Tente de novo.", error: true }]);
      }
    });
  }

  return (
    <div className="flex h-full flex-col">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold text-ink">Teste (sem efeito real)</span>
        {msgs.length > 0 ? <button type="button" onClick={() => setMsgs([])} className="rounded text-xs text-faint underline decoration-line decoration-1 underline-offset-2 transition-colors hover:text-ink hover:decoration-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">Limpar</button> : null}
      </div>

      <div className="mb-2 flex flex-wrap gap-1">
        {PRESETS.map((p) => (
          <button key={p} type="button" onClick={() => send(p)} className="rounded-full border border-line px-2 py-1 text-[11px] text-muted transition-colors hover:border-brand hover:bg-brand-50/40 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">{p}</button>
        ))}
      </div>

      <div aria-live="polite" className="min-h-40 flex-1 space-y-3 overflow-y-auto rounded-lg border border-line bg-surface-2 p-3">
        {msgs.length === 0 ? (
          <p className="py-6 text-center text-xs text-faint">Escreva uma mensagem de paciente ou toque num cenário. Nada aqui cria consulta, cobrança ou mensagem real.</p>
        ) : msgs.map((m, i) =>
          m.error ? (
            <p key={i} role="alert" className="anim-field text-center text-xs text-danger" data-sandbox-error>{m.text}</p>
          ) : (
            <div key={i} className={m.who === "user" ? "text-right" : "text-left"}>
              <div className={`inline-block max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${m.who === "user" ? "bg-brand-600 text-white" : "bg-white text-ink border border-line"}`}>{m.text}</div>
              {m.turn ? <Inspector turn={m.turn} /> : null}
            </div>
          ),
        )}
        {pending ? <p className="text-left text-xs text-faint">O agente está pensando…</p> : null}
      </div>

      <div className="mt-2 flex items-center gap-2">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") send(text); }}
          placeholder="Mensagem do paciente…"
          className="input input-sm flex-1"
        />
        <button type="button" onClick={() => send(text)} disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}Enviar</button>
      </div>
    </div>
  );
}

function Inspector({ turn }: { turn: SandboxTurn }) {
  return (
    <div className="mt-1 rounded-lg border border-dashed border-line bg-white/60 p-2 text-left text-[11px] text-muted">
      <div><span className="font-semibold text-ink">Situação:</span> {turn.flowLabel}</div>
      {turn.retrieved.length > 0 ? <div><span className="font-semibold text-ink">Conhecimento usado:</span> {turn.retrieved.join(" · ")}</div> : null}
      {turn.guardrail ? <div className="text-danger"><span className="font-semibold">Guardrail:</span> {turn.guardrail}</div> : null}
      {turn.tool ? (
        turn.tool.blocked ? (
          <div className="text-danger"><span className="font-semibold">Ferramenta {turn.tool.label}:</span> {turn.tool.blocked}</div>
        ) : (
          <div><span className="font-semibold text-ink">Ferramenta {turn.tool.label}</span>{turn.tool.args ? ` (${turn.tool.args})` : ""}: {turn.tool.dryRun}</div>
        )
      ) : null}
      {turn.handoff ? <div className="text-warn"><span className="font-semibold">Handoff:</span> passaria para um humano.</div> : null}
    </div>
  );
}
