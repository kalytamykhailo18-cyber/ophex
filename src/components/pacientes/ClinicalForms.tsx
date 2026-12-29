"use client";

import { useActionState, useEffect, useState } from "react";
import { addProblem, addMedication, updateSafety } from "@/lib/actions/clinical";
import { useToast } from "@/components/ui/Toast";
import { IconPlus } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { Spinner } from "@/components/ui/SubmitButton";
import { clinicTodayISO } from "@/lib/format";

// Formulário para adicionar um problema/condição à lista de problemas (spec 8.1).
export function ProblemForm({ patientId }: { patientId: string }) {
  const [state, action, pending] = useActionState(addProblem, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  const toast = useToast();

  useEffect(() => {
    if (state?.ok) {
      panelRef.current?.reset();
      setOpen(false);
      toast.success("Problema adicionado à lista.");
    }
  }, [state, toast, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-outline w-full">
        <IconPlus className="h-4 w-4" /> Adicionar problema
      </button>
    );
  }

  return (
    <form ref={panelRef} action={action} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <input type="hidden" name="patientId" value={patientId} />
      <div>
        <label className="label">Problema / condição</label>
        <input name="label" required placeholder="Ex.: Lombalgia crônica" className="input" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label">CID-10</label>
          <input name="code" placeholder="Opcional (M54.5)" className="input" />
        </div>
        <div>
          <label className="label">Início</label>
          <input name="onsetDate" type="date" max={clinicTodayISO()} className="input" />
        </div>
      </div>
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Salvando..." : "Salvar"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}

// Formulário para adicionar/reconciliar uma medicação (spec 8.1).
export function MedicationForm({ patientId }: { patientId: string }) {
  const [state, action, pending] = useActionState(addMedication, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  const toast = useToast();

  useEffect(() => {
    if (state?.ok) {
      panelRef.current?.reset();
      setOpen(false);
      toast.success("Medicação registrada.");
    }
  }, [state, toast, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-outline w-full">
        <IconPlus className="h-4 w-4" /> Adicionar medicação
      </button>
    );
  }

  return (
    <form ref={panelRef} action={action} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <input type="hidden" name="patientId" value={patientId} />
      <div>
        <label className="label">Medicação</label>
        <input name="name" required placeholder="Ex.: Ibuprofeno" className="input" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label">Dose</label>
          <input name="dose" placeholder="600 mg" className="input" />
        </div>
        <div>
          <label className="label">Frequência</label>
          <input name="frequency" placeholder="8/8h" className="input" />
        </div>
      </div>
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Salvando..." : "Salvar"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}

// Editor do cabeçalho de segurança clínica: alergias, risco e sexo (spec 8.0).
export function SafetyForm({
  patientId,
  allergies,
  riskFlags,
  sex,
}: {
  patientId: string;
  allergies: string | null;
  riskFlags: string | null;
  sex: string;
}) {
  const [state, action, pending] = useActionState(updateSafety, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  const toast = useToast();

  useEffect(() => {
    if (state?.ok) {
      setOpen(false);
      toast.success("Alergias e risco atualizados.");
    }
  }, [state, toast]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-outline">
        Editar alergias e risco
      </button>
    );
  }

  return (
    <form ref={panelRef} action={action} className="anim-field mt-3 space-y-2 rounded-xl border border-line bg-surface p-3">
      <input type="hidden" name="patientId" value={patientId} />
      <div>
        <label className="label">Alergias conhecidas</label>
        <input name="allergies" defaultValue={allergies ?? ""} placeholder="Ex.: Dipirona, Penicilina" className="input" />
      </div>
      <div>
        <label className="label">Sinalizadores de risco</label>
        <input name="riskFlags" defaultValue={riskFlags ?? ""} placeholder="Ex.: Anticoagulado, gestante" className="input" />
      </div>
      <div>
        <label className="label">Sexo biológico</label>
        <select name="sex" defaultValue={sex} className="select max-w-[200px]">
          <option value="unspecified">Não informado</option>
          <option value="female">Feminino</option>
          <option value="male">Masculino</option>
          <option value="other">Outro</option>
        </select>
      </div>
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">
          {pending && <Spinner className="mr-2" />}
          {pending ? "Salvando..." : "Salvar"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
