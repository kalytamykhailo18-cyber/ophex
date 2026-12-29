"use client";

import { useState } from "react";
import { recordProcedure } from "@/lib/actions/procedures";
import { IconPlus } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { SubmitButton } from "@/components/ui/SubmitButton";

type ServiceOption = { id: string; name: string; requiresConsent: boolean };

// Registra um procedimento realizado a partir do catálogo (spec 8.5) e leva ao
// detalhe. O médico escolhe o serviço ou informa um nome livre.
export default function NewProcedureButton({
  patientId,
  encounterId,
  services,
}: {
  patientId: string;
  encounterId?: string;
  services: ServiceOption[];
}) {
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-outline w-full">
        <IconPlus className="h-4 w-4" /> Registrar procedimento
      </button>
    );
  }
  return (
    <form ref={panelRef} action={recordProcedure} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3 text-left">
      <input type="hidden" name="patientId" value={patientId} />
      {encounterId ? <input type="hidden" name="encounterId" value={encounterId} /> : null}
      <div>
        <label className="label">Procedimento do catálogo</label>
        <select name="serviceId" className="select">
          <option value="">— Sem catálogo (nome livre) —</option>
          {services.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.requiresConsent ? " (exige consentimento)" : ""}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className="label">Nome (opcional se vier do catálogo)</label>
        <input name="name" placeholder="Ex.: Infiltração guiada" className="input" />
      </div>
      <div className="flex gap-2">
        <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Registrando...">Registrar</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
