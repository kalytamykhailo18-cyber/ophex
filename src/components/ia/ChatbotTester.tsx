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
  const [current, setCurrent] = useState<string | null>(start);
  const [steps, setSteps] = useState<Step[]>(start ? [{ from: "bot", text: byId.get(start)!.message || byId.get(start)!.title }] : []);
  const [text, setText] = useState("");
  const [ended, setEnded] = useState(false);

  const node = current ? byId.get(current) : null;

  function go(targetId: string | null, pick?: string) {
    const next = targetId && byId.has(targetId) ? byId.get(targetId)! : null;
    setSteps((prev) => {
      const out = [...prev];
      if (pick) out.push({ from: "patient", text: pick });
      if (!next) { out.push({ from: "bot", text: "(sem destino — ajuste o fluxo)" }); return out; }
      if (next.kind === "action") {
        const t = next.action ? toolByKey[next.action] : null;
        out.push({ from: "bot", text: next.message || t?.label || "Processando…", note: `Ação (dry-run): ${t?.label ?? next.action ?? "—"}. Nada real é executado.` });
      } else if (next.kind === "handoff") {
        out.push({ from: "bot", text: next.message || "Vou te passar para um atendente.", note: "Passaria para um humano." });
      } else {
        out.push({ from: "bot", text: next.message || next.title });
      }
      return out;
    });
    if (!next) { setEnded(true); setCurrent(null); return; }
    if (next.kind === "handoff") { setEnded(true); setCurrent(next.id); return; }
    if (next.kind === "action") {
      // Ação segue para o próximo nó automaticamente (ou encerra).
      if (next.nextNodeId && byId.has(next.nextNodeId)) { setCurrent(next.nextNodeId); setStepsAfterAction(next.nextNodeId); }
      else { setEnded(true); setCurrent(next.id); }
      return;
    }
    setCurrent(next.id);
    if (next.options.length === 0 && !next.nextNodeId) setEnded(true);
  }

  // Após uma ação, emite a mensagem do próximo nó.
  function setStepsAfterAction(nextId: string) {
    const n = byId.get(nextId);
    if (!n) return;
    setSteps((prev) => [...prev, { from: "bot", text: n.message || n.title }]);
    if (n.options.length === 0 && !n.nextNodeId && n.kind !== "action") setEnded(true);
  }

  function sendFree() {
    const t = text.trim();
    if (!t) return;
    setText("");
    setSteps((prev) => [...prev, { from: "patient", text: t }, { from: "bot", text: fallback === "ai" ? "Não encontrei no menu. Vou acionar o assistente de IA." : "Não encontrei no menu. Vou te passar para um atendente.", note: `Fallback: ${fallbackLabel[fallback] ?? fallback}` }]);
    setEnded(true);
  }

  function reset() {
    setCurrent(start);
    setSteps(start ? [{ from: "bot", text: byId.get(start)!.message || byId.get(start)!.title }] : []);
    setEnded(false);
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
