"use client";

import { useState } from "react";
import { toolByKey } from "@/lib/ai-agents";
import { fallbackLabel, type FlowNode } from "@/lib/chatbot";

type Step = { from: "bot" | "patient"; text: string; note?: string };

// Executor de teste (spec 11.6): percorre o fluxo de forma determinística, sem
// efeito real. Mostra mensagens, opções clicáveis, o dry-run de ações e a
// passagem para humano; e demonstra o fallback quando o paciente digita algo
// fora do menu (nunca silêncio).
export default function ChatbotTester({ nodes, startNodeId, fallback }: { nodes: FlowNode[]; startNodeId: string | null; fallback: string }) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const start = startNodeId && byId.has(startNodeId) ? startNodeId : null;

  // Espelha advanceInto() do runtime (ai/chatbot-runtime.ts): a partir de um nó,
  // encadeia mensagens e ações sequenciais num só avanço e PÁRA no primeiro nó
  // que espera resposta (menu com opções) ou encerra (handoff / sem saída),
  // igual ao atendimento real, que concatena as mensagens numa só resposta. Sem
  // isto o testador travava num fluxo sequencial (mensagem → próximo nó, sem
  // menu): não mostrava botão, não encerrava, e os nós seguintes ficavam sem
  // como serem testados — divergindo do que o paciente veria de verdade. Cap de
  // profundidade 6 igual ao runtime, para um ciclo não rodar para sempre.
  function walkFrom(node: FlowNode | null): { steps: Step[]; rest: string | null; ended: boolean } {
    const out: Step[] = [];
    let cur: FlowNode | null = node;
    let depth = 0;
    for (;;) {
      if (!cur || depth > 6) {
        if (depth > 6) out.push({ from: "bot", text: "Vou te passar para um atendente.", note: "Encadeamento longo demais; no atendimento real, passaria para um humano." });
        return { steps: out, rest: null, ended: true };
      }
      if (cur.kind === "handoff") {
        out.push({ from: "bot", text: cur.message || "Vou te passar para um atendente.", note: "Passaria para um humano." });
        return { steps: out, rest: null, ended: true };
      }
      if (cur.kind === "action") {
        const t = cur.action ? toolByKey[cur.action] : null;
        out.push({ from: "bot", text: cur.message || t?.label || "Processando…", note: `Ação (dry-run): ${t?.label ?? cur.action ?? "—"}. Nada real é executado.` });
        cur = cur.nextNodeId ? byId.get(cur.nextNodeId) ?? null : null;
        depth++;
        continue;
      }
      // mensagem / menu
      out.push({ from: "bot", text: cur.message || cur.title });
      if (cur.options.length > 0) return { steps: out, rest: cur.id, ended: false };
      if (cur.nextNodeId) { cur = byId.get(cur.nextNodeId) ?? null; depth++; continue; }
      return { steps: out, rest: null, ended: true };
    }
  }

  const [current, setCurrent] = useState<string | null>(() => (start ? walkFrom(byId.get(start)!).rest : null));
  const [steps, setSteps] = useState<Step[]>(() => (start ? walkFrom(byId.get(start)!).steps : []));
  const [ended, setEnded] = useState<boolean>(() => (start ? walkFrom(byId.get(start)!).ended : false));
  const [text, setText] = useState("");

  const node = current ? byId.get(current) : null;

  function go(targetId: string | null, pick?: string) {
    const res = targetId != null && byId.has(targetId) ? walkFrom(byId.get(targetId)!) : null;
    setSteps((prev) => {
      const out = [...prev];
      if (pick) out.push({ from: "patient", text: pick });
      if (!res) { out.push({ from: "bot", text: "(sem destino — ajuste o fluxo)" }); return out; }
      return [...out, ...res.steps];
    });
    if (!res) { setEnded(true); setCurrent(null); return; }
    setCurrent(res.rest);
    setEnded(res.ended);
  }

  function sendFree() {
    const t = text.trim();
    if (!t) return;
    setText("");
    setSteps((prev) => [...prev, { from: "patient", text: t }, { from: "bot", text: fallback === "ai" ? "Não encontrei no menu. Vou acionar o assistente de IA." : "Não encontrei no menu. Vou te passar para um atendente.", note: `Fallback: ${fallbackLabel[fallback] ?? fallback}` }]);
    setEnded(true);
  }

  function reset() {
    const r = start ? walkFrom(byId.get(start)!) : { steps: [] as Step[], rest: null, ended: false };
    setSteps(r.steps);
    setCurrent(r.rest);
    setEnded(r.ended);
  }

  if (!start) return <p className="text-sm text-faint">Defina o nó inicial para testar o fluxo.</p>;

  return (
    <div className="flex h-full flex-col">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-xs font-semibold text-ink">Testar fluxo (sem efeito real)</span>
        <button type="button" onClick={reset} className="rounded text-xs text-faint underline decoration-line decoration-1 underline-offset-2 transition-colors hover:text-ink hover:decoration-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">Reiniciar</button>
      </div>
      <div aria-live="polite" className="min-h-40 flex-1 space-y-2 overflow-y-auto rounded-lg border border-line bg-surface-2 p-3">
        {steps.map((s, i) => (
          <div key={i} className={s.from === "patient" ? "text-right" : "text-left"}>
            <div className={`inline-block max-w-[85%] whitespace-pre-wrap rounded-xl px-3 py-2 text-sm ${s.from === "patient" ? "bg-brand-600 text-white" : "border border-line bg-white text-ink"}`}>{s.text}</div>
            {s.note ? <div className="mt-0.5 text-[11px] text-muted">{s.note}</div> : null}
          </div>
        ))}
        {!ended && node && node.kind === "message" && node.options.length > 0 ? (
          <div className="flex flex-wrap gap-1 pt-1">
            {node.options.map((o, i) => (
              <button key={i} type="button" onClick={() => go(o.targetNodeId, o.label)} className="rounded-full border border-brand-100 bg-brand-50 px-2 py-1 text-[11px] text-brand transition-colors hover:bg-brand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">{o.label || "(sem rótulo)"}</button>
            ))}
          </div>
        ) : null}
        {ended ? <p className="pt-1 text-center text-xs text-faint">Fim do caminho. Reinicie para testar outro.</p> : null}
      </div>
      <div className="mt-2 flex items-center gap-2">
        <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") sendFree(); }} placeholder="Digitar algo fora do menu…" aria-label="Mensagem fora do menu para testar o fallback" className="input input-sm flex-1" />
        <button type="button" onClick={sendFree} className="btn btn-sm btn-outline">Enviar</button>
      </div>
    </div>
  );
}
