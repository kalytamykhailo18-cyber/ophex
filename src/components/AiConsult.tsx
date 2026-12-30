"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { createEncounter } from "@/lib/actions/encounters";
import { summarizeTranscript } from "@/lib/actions/ai";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { IconSparkles } from "@/components/icons";
import { Spinner } from "@/components/ui/SubmitButton";

export default function AiConsult({ patientId, consentGranted }: { patientId: string; consentGranted: boolean }) {
  const [open, setOpen] = useState(false);
  const [transcript, setTranscript] = useState("");
  const [complaint, setComplaint] = useState("");
  const [notes, setNotes] = useState("");
  const [diagnosis, setDiagnosis] = useState("");
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [notConfigured, setNotConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [aiPending, startAi] = useTransition();
  const { triggerRef, panelRef } = useRevealFocus<HTMLDivElement>(open, undefined, { focusPanel: true, onClose: () => setOpen(false) });

  const mediaRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const [saveState, saveAction, saving] = useActionState(createEncounter, undefined);
  useEffect(() => {
    if (saveState?.ok) {
      setOpen(false);
      setTranscript("");
      setComplaint("");
      setNotes("");
      setDiagnosis("");
    }
  }, [saveState]);

  // Extensão a partir do tipo real gravado pelo navegador. O Safari (macOS/iOS)
  // grava em audio/mp4 (AAC), não webm; mandar um .webm com bytes mp4 faz a API de
  // transcrição (que detecta o formato pela extensão/conteúdo) falhar ou degradar.
  function audioExt(type: string): string {
    const t = type.toLowerCase();
    if (t.includes("mp4") || t.includes("m4a") || t.includes("aac")) return "mp4";
    if (t.includes("ogg")) return "ogg";
    if (t.includes("mpeg") || t.includes("mp3")) return "mp3";
    if (t.includes("wav")) return "wav";
    return "webm";
  }

  async function uploadAudio(blob: Blob) {
    setTranscribing(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("audio", blob, `consulta.${audioExt(blob.type)}`);
      // O servidor confirma o consentimento do paciente antes de transcrever (§39); envia
      // o patientId para que a checagem não dependa só da trava do cliente.
      fd.append("patientId", patientId);
      const r = await fetch("/api/ai/transcribe", { method: "POST", body: fd });
      const d = await r.json();
      if (d.configured === false) setNotConfigured(true);
      else if (d.text) setTranscript((t) => (t ? t + "\n" : "") + d.text);
      else if (d.error) setError(d.error);
    } catch {
      setError("Falha ao enviar o áudio.");
    } finally {
      setTranscribing(false);
    }
  }

  async function toggleRec() {
    // Gravar a consulta é ação dependente de consentimento (§39). Guarda defensiva:
    // a UI já desabilita o botão sem consentimento; isto evita capturar/transcrever
    // áudio do paciente caso o clique ocorra de outra forma.
    if (!consentGranted) { setError("Consentimento do paciente necessário para gravar a consulta."); return; }
    if (recording) {
      mediaRef.current?.stop();
      setRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mr = new MediaRecorder(stream);
      chunksRef.current = [];
      mr.ondataavailable = (e) => chunksRef.current.push(e.data);
      mr.onstop = async () => {
        // Usa o tipo REAL escolhido pelo navegador (mr.mimeType traz ";codecs=..."),
        // não um "audio/webm" fixo: no Safari o container é mp4, e rotular errado
        // quebra a transcrição.
        const realType = (mr.mimeType || "audio/webm").split(";")[0];
        const blob = new Blob(chunksRef.current, { type: realType });
        stream.getTracks().forEach((t) => t.stop());
        await uploadAudio(blob);
      };
      mr.start();
      mediaRef.current = mr;
      setRecording(true);
    } catch {
      setError("Não foi possível acessar o microfone.");
    }
  }

  function generate() {
    if (!consentGranted) { setError("Consentimento do paciente necessário para o resumo por IA."); return; }
    setError(null);
    setNotConfigured(false);
    startAi(async () => {
      const res = await summarizeTranscript(patientId, transcript);
      if (!res.configured) {
        setNotConfigured(true);
        return;
      }
      if (res.error) {
        setError(res.error);
        return;
      }
      if (res.summary) {
        setComplaint(res.summary.complaint);
        setNotes(res.summary.notes);
        setDiagnosis(res.summary.diagnosis);
      }
    });
  }

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-accent">
        <IconSparkles className="h-4 w-4" /> Atendimento com IA
      </button>
    );
  }

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="group"
      aria-label="Atendimento com IA"
      className="anim-field w-full space-y-3 rounded-2xl border border-accent/30 bg-accent-50/50 p-5 outline-none"
    >
      <div className="flex items-center justify-between">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
          <IconSparkles className="h-4 w-4 text-accent" /> Atendimento com IA
        </h3>
        <button onClick={() => setOpen(false)} className="rounded text-xs font-medium text-muted underline decoration-line decoration-1 underline-offset-2 transition-colors hover:text-ink hover:decoration-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand">fechar</button>
      </div>

      {!consentGranted ? (
        <p className="rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-xs text-warn" data-ai-consent-block>
          Gravação e resumo por IA exigem o consentimento do paciente (LGPD). Registre o consentimento no cadastro do paciente para habilitar. Você ainda pode escrever o atendimento manualmente abaixo.
        </p>
      ) : null}

      <div className="flex items-center gap-2" aria-live="polite">
        <button
          type="button"
          onClick={toggleRec}
          disabled={!consentGranted}
          aria-disabled={!consentGranted || undefined}
          title={!consentGranted ? "Consentimento do paciente necessário para gravar" : undefined}
          className={`btn btn-sm text-white disabled:opacity-50 ${recording ? "bg-danger hover:brightness-95" : "bg-brand hover:bg-brand-600"}`}
        >
          <span className={`h-2 w-2 rounded-full ${recording ? "animate-pulse bg-white" : "bg-white/80"}`} />
          {recording ? "Parar gravação" : "Gravar consulta"}
        </button>
        {transcribing ? <span className="text-xs text-muted">transcrevendo...</span> : null}
      </div>

      <textarea
        value={transcript}
        onChange={(e) => setTranscript(e.target.value)}
        rows={4}
        placeholder="Transcrição da consulta (grave acima ou cole o texto aqui)"
        className="textarea bg-surface"
      />

      <button type="button" onClick={generate} disabled={aiPending || !transcript.trim() || !consentGranted} aria-busy={aiPending || undefined} data-pending={aiPending ? "" : undefined} className="btn btn-sm btn-accent disabled:opacity-50">
        {aiPending ? <Spinner className="h-4 w-4" /> : <IconSparkles className="h-4 w-4" />} {aiPending ? "Resumindo..." : "Gerar resumo com IA"}
      </button>

      <div aria-live="polite">
        {notConfigured ? (
          <p className="rounded-lg bg-warn-50 px-3 py-2 text-xs text-warn">
            Conecte uma chave de IA (aba Inteligência) para transcrição e resumo automáticos. Você
            ainda pode escrever o atendimento manualmente abaixo.
          </p>
        ) : null}
        {error ? <p role="alert" className="text-xs text-danger">{error}</p> : null}
      </div>

      <form action={saveAction} className="space-y-2 border-t border-accent/20 pt-3">
        <input type="hidden" name="patientId" value={patientId} />
        <input name="complaint" value={complaint} onChange={(e) => setComplaint(e.target.value)} placeholder="Queixa principal" className="input bg-surface" />
        <textarea name="notes" required value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} placeholder="Evolução, exame, conduta" className="textarea bg-surface" />
        <input name="diagnosis" value={diagnosis} onChange={(e) => setDiagnosis(e.target.value)} placeholder="Diagnóstico / CID" className="input bg-surface" />
        {saveState?.error ? <p role="alert" className="text-xs text-danger">{saveState.error}</p> : null}
        <p className="text-xs text-muted">O médico revisa e confirma. Nada é salvo no prontuário sem esta confirmação.</p>
        <button type="submit" disabled={saving} aria-busy={saving || undefined} data-pending={saving ? "" : undefined} className="btn btn-sm btn-primary">
          {saving && <Spinner className="mr-2" />}
          {saving ? "Salvando..." : "Salvar no prontuário"}
        </button>
      </form>
    </div>
  );
}
