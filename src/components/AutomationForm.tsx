"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createAutomation } from "@/lib/actions/automations";
import { triggerLabel } from "@/lib/format";

const TRIGGERS = [
  "appointment_reminder",
  "post_visit_followup",
  "birthday",
  "lead_reactivation",
  "no_show_recovery",
];

export default function AutomationForm() {
  const [state, action, pending] = useActionState(createAutomation, undefined);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) {
      ref.current?.reset();
      setOpen(false);
    }
  }, [state]);

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
      >
        Nova automação
      </button>
    );
  }

  return (
    <form ref={ref} action={action} className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-slate-800">Nova automação</h2>
      <input name="name" required placeholder="Nome (ex.: Lembrete 24h)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      <select name="trigger" defaultValue="appointment_reminder" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
        {TRIGGERS.map((t) => (
          <option key={t} value={t}>{triggerLabel[t]}</option>
        ))}
      </select>
      <input name="delayHours" type="number" min="0" placeholder="Atraso em horas (ex.: 24)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      <textarea name="message" rows={2} placeholder="Mensagem enviada ao paciente" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      {state?.error ? <p className="text-sm text-red-600">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60">
          {pending ? "Salvando..." : "Criar"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">
          Cancelar
        </button>
      </div>
    </form>
  );
}
