"use client";

import { useActionState, useCallback, useEffect, useRef, useState } from "react";
import { saveEncounterDraft, signEncounter } from "@/lib/actions/encounters";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";
import { VITAL_FIELDS, isOutOfRange } from "@/lib/vitals";

type Draft = {
  complaint: string;
  subjective: string;
  objective: string;
  assessment: string;
  plan: string;
  vitals: Record<string, string>;
  // Retorno recomendado em N dias (§2.3). String para o input; "" = sem retorno.
  returnInDays: string;
};

export type EncounterEditorProps = {
  id: string;
  initial: Draft;
  // Seções do atendimento anterior assinado, para o "puxar anterior" (spec 8.2).
  previous: { subjective: string; objective: string; assessment: string; plan: string } | null;
};

function buildFd(id: string, d: Draft): FormData {
  const fd = new FormData();
  fd.set("id", id);
  fd.set("complaint", d.complaint);
  fd.set("subjective", d.subjective);
  fd.set("objective", d.objective);
  fd.set("assessment", d.assessment);
  fd.set("plan", d.plan);
  fd.set("returnInDays", d.returnInDays ?? "");
  for (const f of VITAL_FIELDS) fd.set(`vital_${f.key}`, d.vitals[f.key] ?? "");
  return fd;
}

const SECTIONS: { key: keyof Draft; label: string; hint: string }[] = [
  { key: "subjective", label: "Subjetivo", hint: "Queixa, história, relato do paciente" },
  { key: "objective", label: "Objetivo", hint: "Exame físico, achados, medidas" },
  { key: "assessment", label: "Avaliação", hint: "Hipóteses e diagnóstico (obrigatório para assinar)" },
  { key: "plan", label: "Conduta", hint: "Plano, prescrição, orientações (obrigatório para assinar)" },
];

export default function EncounterEditor({ id, initial, previous }: EncounterEditorProps) {
  const [draft, setDraft] = useState<Draft>(initial);
  const [dirty, setDirty] = useState(false);
  const [savedLabel, setSavedLabel] = useState<string>("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Verdadeiro quando o usuário editou DEPOIS do último flush despachado. Serve
  // para não marcar o rascunho como "salvo"/limpo quando um autossalvamento
  // conclui mas já há teclas digitadas depois dele — senão a guarda de saída
  // deixa de avisar e a última edição clínica pode se perder ao navegar.
  const editedSinceFlush = useRef(false);

  const [saveState, saveDispatch, savePending] = useActionState(saveEncounterDraft, undefined);
  const [signState, signDispatch, signPending] = useActionState(signEncounter, undefined);

  // Mantém a última versão do rascunho acessível ao timer de autossalvamento.
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const flush = useCallback(() => {
    editedSinceFlush.current = false;
    saveDispatch(buildFd(id, draftRef.current));
  }, [saveDispatch, id]);

  function update<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
    setDirty(true);
    editedSinceFlush.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => flush(), 1400);
  }
  function updateVital(key: string, value: string) {
    setDraft((d) => ({ ...d, vitals: { ...d.vitals, [key]: value } }));
    setDirty(true);
    editedSinceFlush.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => flush(), 1400);
  }

  // Indicador "salvo HH:MM" quando o autossalvamento conclui.
  useEffect(() => {
    if (saveState?.ok && saveState.savedAt) {
      // Só limpa "sujo" se nada foi editado desde o flush que acabou de salvar;
      // caso contrário mantém sujo (um novo flush já está agendado) p/ a guarda
      // de saída continuar protegendo as teclas mais recentes.
      if (!editedSinceFlush.current) setDirty(false);
      setSavedLabel(new Date(saveState.savedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }));
    }
  }, [saveState]);

  // Guarda contra sair com alterações não salvas (spec 8.2): recarregar/fechar
  // a aba E navegar no app (barra lateral, links) pedem confirmação enquanto
  // houver rascunho não salvo. Centralizado no UnsavedGuardProvider do layout.
  useUnsavedGuard(dirty);

  function carryForward() {
    if (!previous) return;
    const tag = (s: string) => (s.trim() ? `[copiado do atendimento anterior]\n${s.trim()}` : "");
    setDraft((d) => ({
      ...d,
      subjective: d.subjective.trim() ? d.subjective : tag(previous.subjective),
      objective: d.objective.trim() ? d.objective : tag(previous.objective),
      assessment: d.assessment.trim() ? d.assessment : tag(previous.assessment),
      plan: d.plan.trim() ? d.plan : tag(previous.plan),
    }));
    setDirty(true);
    editedSinceFlush.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => flush(), 400);
  }

  const status = savePending
    ? "Salvando..."
    : dirty
      ? "Alterações não salvas"
      : savedLabel
        ? `Salvo ${savedLabel}`
        : "Rascunho";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="badge badge-warn">Rascunho</span>
          <span className={`text-xs ${dirty ? "text-warn" : "text-faint"}`} aria-live="polite">{status}</span>
        </div>
        <div className="flex gap-2">
          {previous ? (
            <button type="button" onClick={carryForward} className="btn btn-sm btn-outline">Puxar atendimento anterior</button>
          ) : null}
          <button type="button" onClick={flush} disabled={savePending} aria-busy={savePending || undefined} data-pending={savePending ? "" : undefined} className="btn btn-sm btn-outline">Salvar rascunho</button>
        </div>
      </div>

      <div className="card card-pad">
        <label className="label">Queixa principal</label>
        <input
          name="complaint"
          value={draft.complaint}
          onChange={(e) => update("complaint", e.target.value)}
          placeholder="Ex.: Dor lombar há 3 semanas"
          className="input"
        />
      </div>

      {/* Sinais vitais com destaque de fora-da-faixa (spec 8.2). */}
      <div className="card card-pad">
        <div className="text-sm font-semibold text-ink">Sinais vitais</div>
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {VITAL_FIELDS.map((f) => {
            const val = draft.vitals[f.key] ?? "";
            const out = isOutOfRange(f, val);
            return (
              <div key={f.key}>
                <label className="label">{f.label} <span className="text-faint">({f.unit})</span></label>
                <input
                  name={`vital_${f.key}`}
                  inputMode="decimal"
                  value={val}
                  onChange={(e) => updateVital(f.key, e.target.value)}
                  className={`input ${out ? "border-danger text-danger" : ""}`}
                  aria-invalid={out}
                />
                {out ? <p className="anim-field mt-0.5 text-[11px] text-danger">Fora da faixa ({f.min ?? "–"}–{f.max ?? "–"})</p> : null}
              </div>
            );
          })}
        </div>
      </div>

      {/* Seções estruturadas SOAP. */}
      {SECTIONS.map((s) => (
        <div key={s.key} className="card card-pad">
          <label className="label">{s.label}</label>
          <p className="mb-1 text-[11px] text-faint">{s.hint}</p>
          <textarea
            name={s.key}
            rows={s.key === "assessment" || s.key === "plan" ? 3 : 4}
            value={draft[s.key] as string}
            onChange={(e) => update(s.key, e.target.value)}
            className="textarea"
          />
        </div>
      ))}

      {/* Retorno recomendado (§2.3): o aviso de retorno é agendado a partir deste prazo. */}
      <div className="card card-pad">
        <label className="label" htmlFor="returnInDays">Retorno recomendado</label>
        <p className="mb-1 text-[11px] text-faint">Em quantos dias o paciente deve retornar. Deixe em branco se não houver retorno. O aviso é enviado conforme o prazo se aproxima.</p>
        <div className="flex items-center gap-2">
          <input
            id="returnInDays"
            name="returnInDays"
            type="number"
            min={1}
            max={3650}
            inputMode="numeric"
            value={draft.returnInDays}
            onChange={(e) => update("returnInDays", e.target.value.replace(/\D+/g, ""))}
            className="input w-28"
            placeholder="ex.: 30"
          />
          <span className="text-sm text-muted">dias</span>
        </div>
      </div>

      {signState?.error ? (
        <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{signState.error}</p>
      ) : null}
      {saveState?.error ? (
        <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{saveState.error}</p>
      ) : null}

      <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-surface-2 px-4 py-3">
        <p className="text-xs text-muted">
          Assinar valida Avaliação e Conduta, grava o atendimento e o bloqueia. Depois, só adendos datados.
        </p>
        <button
          type="button"
          onClick={() => signDispatch(buildFd(id, draftRef.current))}
          disabled={signPending}
          aria-busy={signPending || undefined}
          data-pending={signPending ? "" : undefined}
          className="btn btn-primary"
        >
          {signPending ? "Assinando..." : "Assinar e finalizar"}
        </button>
      </div>
    </div>
  );
}
