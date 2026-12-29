"use client";

import { useActionState, useEffect, useState } from "react";
import { createAutomation } from "@/lib/actions/automations";
import { triggerLabel } from "@/lib/format";
import { IconPlus, IconBolt } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { Spinner } from "@/components/ui/SubmitButton";

const TRIGGERS = [
  "appointment_reminder",
  "post_visit_followup",
  "birthday",
  "lead_reactivation",
  "no_show_recovery",
  "payment_overdue",
  "payment_paid",
  "new_lead",
  "stage_change",
];

export default function AutomationForm() {
  const [state, action, pending] = useActionState(createAutomation, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });

  useEffect(() => {
    if (state?.ok) {
      panelRef.current?.reset();
      setOpen(false);
    }
  }, [state, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-primary w-full">
        <IconPlus className="h-4 w-4" /> Nova automação
      </button>
    );
  }

  return (
    <form ref={panelRef} action={action} className="anim-field card card-pad space-y-3">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconBolt className="h-4 w-4" /></span>
        <h2 className="text-sm font-semibold text-ink">Nova automação</h2>
      </div>

      <div>
        <label className="label">Nome</label>
        <input name="name" required placeholder="Ex.: Lembrete 24h" className="input" />
      </div>

      <div>
        <label className="label">Gatilho</label>
        <select name="trigger" defaultValue="appointment_reminder" className="select">
          {TRIGGERS.map((t) => (
            <option key={t} value={t}>{triggerLabel[t]}</option>
          ))}
        </select>
      </div>

      <div>
        <label className="label">Atraso (horas)</label>
        <input name="delayHours" type="number" min="0" placeholder="Ex.: 24" className="input" />
      </div>

      <div>
        <label className="label">Mensagem</label>
        <textarea name="message" rows={2} placeholder="Mensagem enviada ao paciente" className="textarea" />
        <p className="mt-1 text-xs text-faint">Use {"{paciente}"}, {"{clinica}"} e {"{agendamento}"} (link de agendamento online da unidade, quando ativo).</p>
      </div>

      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}

      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-primary flex-1">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Salvando..." : "Criar"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
