"use client";

import { useActionState } from "react";
import { captureRecordingConsent, generateAiDraft, acceptAiDraft, discardAiDraft, type AiAssistState } from "@/lib/actions/ai-clinical";
import { IconSparkles } from "@/components/icons";
import { Spinner } from "@/components/ui/SubmitButton";

type Draft = {
  consentCaptured: boolean;
  status: "empty" | "ready" | "accepted" | "discarded";
  transcript: string | null;
  draftSubjective: string | null;
  draftObjective: string | null;
  draftAssessment: string | null;
  draftPlan: string | null;
  flagged: string | null;
  model: string | null;
};

const SOAP: { key: keyof Draft; label: string }[] = [
  { key: "draftSubjective", label: "Subjetivo" },
  { key: "draftObjective", label: "Objetivo" },
  { key: "draftAssessment", label: "Avaliação" },
  { key: "draftPlan", label: "Conduta" },
];

export default function AiAssistPanel({
  encounterId,
  draft,
  aiOn,
}: {
  encounterId: string;
  draft: Draft | null;
  aiOn: boolean;
}) {
  const [state, generate, pending] = useActionState<AiAssistState, FormData>(generateAiDraft, undefined);

  const consentCaptured = draft?.consentCaptured ?? false;
  const status = draft?.status ?? "empty";

  return (
    <div className="card card-pad space-y-3">
      <div className="flex items-center gap-2">
        <IconSparkles className="h-5 w-5 text-brand" />
        <h3 className="text-sm font-semibold text-ink">Assistente de IA do atendimento</h3>
      </div>
      <p className="text-xs text-faint">
        A IA apenas sugere um rascunho a partir da transcrição. Você revisa, edita e assina — a assinatura é sempre do médico, nunca da IA.
        {aiOn ? "" : " IA não conectada: o rascunho é estruturado localmente e marcado para revisão atenta."}
      </p>

      {/* Consentimento primeiro (spec 8.9) */}
      {!consentCaptured ? (
        <div className="rounded-xl border border-warn/30 bg-warn-50 p-3">
          <p className="text-sm text-warn">
            Gravar ou transcrever a consulta exige o consentimento do paciente. Registre o consentimento para habilitar a transcrição.
            O conteúdo segue a LGPD (retenção, acesso e exclusão).
          </p>
          <form action={captureRecordingConsent} className="mt-2">
            <input type="hidden" name="encounterId" value={encounterId} />
            <button className="btn btn-sm btn-primary">Registrar consentimento para gravação</button>
          </form>
        </div>
      ) : status === "ready" ? (
        // Rascunho pronto: fonte (transcrição) x rascunho de IA, lado a lado.
        <div className="space-y-3">
          <div className="rounded-lg border border-brand-100 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-700">
            Rascunho de IA — revise e assine. Não substitui a decisão clínica.
          </div>
          {draft?.flagged ? (
            <p className="rounded-lg bg-warn-50 px-3 py-2 text-xs text-warn">{draft.flagged}</p>
          ) : null}
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <div className="label">Transcrição (fonte)</div>
              <div className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-surface-2 p-2 text-xs text-muted">
                {draft?.transcript || "—"}
              </div>
            </div>
            <div>
              <div className="label">Rascunho estruturado</div>
              <div className="max-h-56 space-y-2 overflow-auto rounded-lg border border-line p-2">
                {SOAP.map((s) => (
                  <div key={s.key}>
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{s.label}</div>
                    <div className="whitespace-pre-wrap text-xs text-ink">{(draft?.[s.key] as string) || "—"}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="flex gap-2">
            <form action={acceptAiDraft}>
              <input type="hidden" name="encounterId" value={encounterId} />
              <button className="btn btn-sm btn-primary">Aceitar no atendimento</button>
            </form>
            <form action={discardAiDraft}>
              <input type="hidden" name="encounterId" value={encounterId} />
              <button className="btn btn-sm btn-ghost">Descartar</button>
            </form>
          </div>
        </div>
      ) : status === "accepted" ? (
        <div className="rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success">
          Rascunho de IA aceito no atendimento abaixo. Edite o que precisar e assine — o registro é atribuído a você.
          <form action={discardAiDraft} className="mt-2">
            <input type="hidden" name="encounterId" value={encounterId} />
            <button className="btn btn-sm btn-ghost">Gerar outro rascunho</button>
          </form>
        </div>
      ) : (
        // Consentido: entrada da transcrição e geração.
        <form action={generate} className="space-y-2">
          <input type="hidden" name="encounterId" value={encounterId} />
          <div>
            <label className="label">Transcrição da consulta (dite ou cole)</label>
            <textarea name="transcript" rows={4} className="textarea" placeholder="Ex.: Paciente refere dor lombar há 3 semanas. Ao exame, PA 130x85, marcha preservada. Hipótese de lombalgia mecânica. Conduta: analgesia e retorno em 15 dias." />
            <p className="mt-0.5 text-[11px] text-faint">Anexar/gravar áudio entra com o microfone e a chave de IA; a transcrição por texto já funciona.</p>
          </div>
          {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
          <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Gerando..." : "Gerar rascunho com IA"}</button>
        </form>
      )}
    </div>
  );
}
