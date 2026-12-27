"use client";

import { useState, useTransition } from "react";
import { dryRunAutomation } from "@/lib/actions/automations";
import { SCENARIOS, type DryRunResult, type StepResult } from "@/lib/automation-builder";

const STATUS_STYLE: Record<StepResult["status"], string> = {
  run: "text-emerald-700",
  skipped: "text-zinc-500",
  held: "text-amber-700",
  blocked: "text-red-700",
  exit: "text-indigo-700",
};
const STATUS_WORD: Record<StepResult["status"], string> = {
  run: "faria",
  skipped: "pularia",
  held: "seguraria",
  blocked: "bloquearia",
  exit: "sairia",
};

export default function AutomationTester({ id }: { id: string }) {
  const [scenario, setScenario] = useState("normal");
  const [result, setResult] = useState<DryRunResult | null>(null);
  const [pending, start] = useTransition();

  const run = (sc: string) => {
    setScenario(sc);
    start(async () => {
      const r = await dryRunAutomation(id, sc);
      setResult(r);
    });
  };

  return (
    <div className="card p-4">
      <h2 className="text-sm font-medium">Testar (sem executar)</h2>
      <p className="mt-1 text-xs opacity-60">Veja o que cada passo faria num cenário. Nada real é enviado.</p>

      <div className="mt-3 space-y-1.5">
        {SCENARIOS.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => run(s.key)}
            disabled={pending}
            className={`block w-full rounded-lg border px-3 py-2 text-left text-sm transition ${scenario === s.key ? "border-brand-200 bg-brand-50" : "border-black/10 hover:border-brand-100"}`}
          >
            {s.label}
          </button>
        ))}
      </div>

      <div aria-live="polite">
        {pending && <p className="mt-3 text-xs opacity-60">Simulando…</p>}

        {result && !pending && (
          <div className="mt-4">
          <ol className="space-y-2">
            {result.steps.map((st, i) => (
              <li key={i} className="text-sm">
                <span className="flex items-center gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-black/5 text-xs">{i + 1}</span>
                  <span className="font-medium">{st.label}</span>
                  <span className={`text-xs ${STATUS_STYLE[st.status]}`}>· {STATUS_WORD[st.status]}</span>
                </span>
                <span className="mt-0.5 block pl-7 text-xs opacity-70">{st.note}</span>
              </li>
            ))}
          </ol>
          <p className="mt-3 rounded-lg bg-black/[0.03] p-2 text-xs opacity-80">{result.summary}</p>
          </div>
        )}
      </div>
    </div>
  );
}
