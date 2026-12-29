"use client";

import { useId, useState, useTransition } from "react";
import { copilotRecordSummaryAction, type CopilotSummaryResult } from "@/lib/actions/copilot";
import { Spinner } from "@/components/ui/SubmitButton";
import { IconSparkles } from "@/components/icons";

// §8c — "Resumir prontuário": ação na própria tela do prontuário. O backend
// (copilotRecordSummaryAction) é determinístico em DEV, checa acesso clínico e
// registra o acesso na auditoria. O resumo é rotulado como gerado por IA, para
// apoio, nunca decisão clínica. Estados de carregando/erro com "tentar de novo".
type Summary = NonNullable<CopilotSummaryResult["summary"]>;

export default function RecordSummaryButton({ patientId }: { patientId: string }) {
  const [pending, start] = useTransition();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const panelId = useId();

  function run() {
    setErr(null);
    setOpen(true);
    start(async () => {
      try {
        const res = await copilotRecordSummaryAction(patientId);
        if (!res.ok) {
          setErr(res.error ?? "Não foi possível gerar o resumo.");
          setSummary(null);
          return;
        }
        setSummary(res.summary ?? null);
      } catch {
        setErr("Não foi possível gerar o resumo agora. Tente novamente.");
        setSummary(null);
      }
    });
  }

  return (
    <div data-record-summary>
      <button
        type="button"
        onClick={run}
        disabled={pending}
        aria-busy={pending || undefined}
        data-pending={pending ? "" : undefined}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-record-summary-run
        className="btn btn-sm btn-outline no-print"
      >
        {pending ? <Spinner className="mr-1" /> : <IconSparkles className="h-4 w-4" />}
        {pending ? "Resumindo..." : "Resumir prontuário"}
      </button>

      {open ? (
        <div id={panelId} data-record-summary-panel aria-live="polite" className="anim-pop origin-top mt-3 rounded-xl border border-accent/30 bg-accent-50 p-3 text-sm">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-accent">Resumo do prontuário (IA · apoio)</span>
            <button type="button" onClick={() => setOpen(false)} className="no-print rounded text-xs text-muted underline decoration-line decoration-1 underline-offset-2 transition-colors hover:text-ink hover:decoration-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">Fechar</button>
          </div>
          {pending ? (
            <p className="text-xs text-muted">Gerando o resumo…</p>
          ) : err ? (
            <p className="rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-xs text-danger" role="alert">
              {err}{" "}
              <button type="button" onClick={run} className="ml-1 font-medium underline">Tentar de novo</button>
            </p>
          ) : summary ? (
            <>
              <p className="whitespace-pre-wrap leading-relaxed text-ink" data-record-summary-text>{summary.text}</p>
              <p className="mt-2 text-[11px] text-faint">
                Gerado por IA para apoio à equipe; não substitui a avaliação clínica. Este acesso ficou registrado.
              </p>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
