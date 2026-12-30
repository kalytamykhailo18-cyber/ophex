"use client";

import { useState, useTransition } from "react";
import { interpretAttachmentAction, sendDocumentToPatientAction } from "@/lib/actions/ai-clinical";

// §9.1/§9.2 — ações de IA sobre um anexo do prontuário, na ótica da equipe.
// Interpretar: resumo para revisão humana (nunca decisão clínica).
// Enviar ao paciente: só documento administrativo, com permissão e consentimento
// conferidos no backend (o botão apenas dispara; o gate decide).
export default function DocumentAiActions({
  documentId,
  patientId,
  administrative,
}: {
  documentId: string;
  patientId: string;
  administrative: boolean;
}) {
  const [summary, setSummary] = useState<string | null>(null);
  const [confNote, setConfNote] = useState<string | null>(null);
  const [sendMsg, setSendMsg] = useState<{ ok: boolean; tone: "success" | "warn" | "danger"; text: string } | null>(null);
  const [interpreting, startInterpret] = useTransition();
  const [sending, startSend] = useTransition();

  function interpret() {
    setSummary(null);
    setConfNote(null);
    startInterpret(async () => {
      try {
        const r = await interpretAttachmentAction(documentId);
        if (!r.ok || !r.interpretation) { setSummary(r.error ?? "Falha."); return; }
        setSummary(r.interpretation.summary);
        setConfNote(r.interpretation.confidenceNote);
      } catch {
        setSummary("Não foi possível interpretar o documento agora. Tente novamente.");
      }
    });
  }

  function send() {
    setSendMsg(null);
    startSend(async () => {
      try {
        const r = await sendDocumentToPatientAction(documentId, patientId);
        if (!r.ok) {
          setSendMsg({ ok: false, tone: "danger", text: r.error ?? "Falha." });
        } else if (r.sent) {
          setSendMsg({ ok: true, tone: "success", text: "Documento enviado ao paciente." });
        } else {
          // Autorizado (permissão + consentimento OK), mas não entregue: diz por quê
          // e aponta a saída, em vez de um "enviado" falso.
          setSendMsg({
            ok: true,
            tone: "warn",
            text: `Documento liberado, mas não enviado automaticamente${r.notSentReason ? `: ${r.notSentReason}` : ""}. Envie pelo canal desejado.`,
          });
        }
      } catch {
        setSendMsg({ ok: false, tone: "danger", text: "Não foi possível liberar o documento agora. Tente novamente." });
      }
    });
  }

  return (
    <div className="mt-1" data-doc-ai={documentId}>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={interpret} disabled={interpreting} aria-busy={interpreting || undefined} data-pending={interpreting ? "" : undefined} className="btn btn-sm btn-ghost" data-doc-interpret>
          {interpreting ? "Interpretando..." : "Interpretar com IA"}
        </button>
        {administrative ? (
          <button type="button" onClick={send} disabled={sending} aria-busy={sending || undefined} data-pending={sending ? "" : undefined} className="btn btn-sm btn-ghost" data-doc-send>
            {sending ? "Enviando..." : "Enviar ao paciente"}
          </button>
        ) : null}
      </div>
      <div aria-live="polite">
        {summary ? (
          <div className="anim-field mt-1 rounded-lg bg-surface-2 p-2 text-xs" data-doc-interpretation>
            <p>{summary}</p>
            {confNote ? <p className="mt-1 text-faint" data-doc-confidence>{confNote}</p> : null}
          </div>
        ) : null}
        {sendMsg ? (
          <p
            className={`anim-field mt-1 text-xs ${sendMsg.tone === "success" ? "text-success" : sendMsg.tone === "warn" ? "text-warn" : "text-danger"}`}
            data-doc-send-result
            data-doc-send-ok={sendMsg.ok ? "1" : "0"}
            data-doc-send-tone={sendMsg.tone}
          >
            {sendMsg.text}
          </p>
        ) : null}
      </div>
    </div>
  );
}
