"use client";

import { useState, useTransition } from "react";
import { dryRunAutomation } from "@/lib/actions/automations";
import { Spinner } from "@/components/ui/SubmitButton";
import { SCENARIOS, type DryRunResult, type StepResult } from "@/lib/automation-builder";

const STATUS_STYLE: Record<StepResult["status"], string> = {
  run: "text-success",
  skipped: "text-muted",
  held: "text-warn",
  blocked: "text-danger",
  exit: "text-accent",
};
const STATUS_WORD: Record<StepResult["status"], string> = {
  run: "faria",
  skipped: "pularia",
  held: "seguraria",
  blocked: "bloquearia",
  exit: "sairia",
};

export default function AutomationTester({ id }: { id: string }) {
  const [scenario, setScenario] = useState("");
  const [result, setResult] = useState<DryRunResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const run = (sc: string) => {
    setScenario(sc);
    setErr(null);
    start(async () => {
      try {
        const r = await dryRunAutomation(id, sc);
        setResult(r);
      } catch {
        setResult(null);
        setErr("Não foi possível simular agora. Tente de novo.");
      }
    });
  };

  return (
    <div className="card p-4">
      <h2 className="text-sm font-medium">Testar (sem executar)</h2>
      <p className="mt-1 text-xs text-muted">Veja o que cada passo faria num cenário. Nada real é enviado.</p>

      <div className="mt-3 space-y-1.5">
        {SCENARIOS.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => run(s.key)}
            disabled={pending}
            aria-pressed={scenario === s.key}
            aria-busy={(pending && scenario === s.key) || undefined}
            className={`flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm shadow-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-wait ${scenario === s.key ? "border-[1.5px] border-brand bg-brand-50" : "border-line bg-surface hover:border-brand hover:bg-brand-50/40"}`}
          >
            {pending && scenario === s.key ? <Spinner className="shrink-0" /> : null}
            {s.label}
          </button>
        ))}
      </div>

      <div aria-live="polite">
        {pending && <p className="mt-3 text-xs text-muted">Simulando…</p>}

        {err && !pending && <p className="mt-3 rounded-lg border border-danger/30 bg-danger-50 p-2 text-xs text-danger">{err}</p>}

        {result && !pending && (
          <div className="mt-4">
          <ol className="space-y-2">
            {result.steps.map((st, i) => (
              <li key={i} className="text-sm">
                <span className="flex items-center gap-2">
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-2 text-xs">{i + 1}</span>
                  <span className="font-medium">{st.label}</span>
                  <span className={`text-xs ${STATUS_STYLE[st.status]}`}>· {STATUS_WORD[st.status]}</span>
                </span>
                <span className="mt-0.5 block pl-7 text-xs text-faint">{st.note}</span>
              </li>
            ))}
          </ol>
          <p className="mt-3 rounded-lg bg-surface-2 p-2 text-xs text-muted">{result.summary}</p>
          </div>
        )}
      </div>
    </div>
  );
}
