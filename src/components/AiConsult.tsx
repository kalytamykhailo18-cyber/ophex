"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { createEncounter } from "@/lib/actions/encounters";
import { summarizeTranscript } from "@/lib/actions/ai";

export default function AiConsult({ patientId }: { patientId: string }) {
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

  async function uploadAudio(blob: Blob) {
    setTranscribing(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("audio", blob, "consulta.webm");
      const r = await fetch("/api/ai/transcribe", { method: "POST", body: fd });
      const d = await r.json();
      if (d.configured === false) {
        setNotConfigured(true);
      } else if (d.text) {
        setTranscript((t) => (t ? t + "\n" : "") + d.text);
      } else if (d.error) {
        setError(d.error);
      }
    } catch {
      setError("Falha ao enviar o áudio.");
    } finally {
      setTranscribing(false);
    }
  }

  async function toggleRec() {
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
        const blob = new Blob(chunksRef.current, { type: "audio/webm" });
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
      <button
        onClick={() => setOpen(true)}
        className="rounded-lg border border-sky-300 px-4 py-2 text-sm font-medium text-sky-700 hover:bg-sky-50"
      >
        Atendimento com IA
      </button>
    );
  }

  return (
    <div className="w-full space-y-3 rounded-xl border border-sky-200 bg-sky-50/40 p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-slate-800">Atendimento com IA</h3>
        <button onClick={() => setOpen(false)} className="text-xs text-slate-500 hover:text-slate-900">
          fechar
        </button>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={toggleRec}
          className={`rounded-lg px-3 py-1.5 text-xs font-medium text-white ${recording ? "bg-red-600 hover:bg-red-700" : "bg-slate-900 hover:bg-slate-800"}`}
        >
          {recording ? "Parar gravação" : "Gravar consulta"}
        </button>
        {transcribing ? <span className="text-xs text-slate-500">transcrevendo...</span> : null}
      </div>

      <textarea
        value={transcript}
        onChange={(e) => setTranscript(e.target.value)}
        rows={4}
        placeholder="Transcrição da consulta (grave acima ou cole o texto aqui)"
        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
      />

      <button
        type="button"
        onClick={generate}
        disabled={aiPending || !transcript.trim()}
        className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white hover:bg-sky-700 disabled:opacity-60"
      >
        {aiPending ? "Resumindo..." : "Gerar resumo com IA"}
      </button>

      {notConfigured ? (
        <p className="text-xs text-amber-700">
          Conecte uma chave de IA (aba IA) para transcrição e resumo automáticos. Você ainda
          pode escrever o atendimento manualmente abaixo.
        </p>
      ) : null}
      {error ? <p className="text-xs text-red-600">{error}</p> : null}

      {/* Rascunho editável, salvo no prontuário após revisão do médico */}
      <form action={saveAction} className="space-y-2 border-t border-sky-200 pt-3">
        <input type="hidden" name="patientId" value={patientId} />
        <input
          name="complaint"
          value={complaint}
          onChange={(e) => setComplaint(e.target.value)}
          placeholder="Queixa principal"
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <textarea
          name="notes"
          required
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Evolução, exame, conduta"
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <input
          name="diagnosis"
          value={diagnosis}
          onChange={(e) => setDiagnosis(e.target.value)}
          placeholder="Diagnóstico / CID"
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        {saveState?.error ? <p className="text-xs text-red-600">{saveState.error}</p> : null}
        <p className="text-xs text-slate-500">
          O médico revisa e confirma. Nada é salvo no prontuário sem esta confirmação.
        </p>
        <button
          type="submit"
          disabled={saving}
          className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
        >
          {saving ? "Salvando..." : "Salvar no prontuário"}
        </button>
      </form>
    </div>
  );
}
