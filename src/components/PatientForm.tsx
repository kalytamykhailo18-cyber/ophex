"use client";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { createPatient } from "@/lib/actions/patients";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FieldError } from "@/components/ui/FieldError";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";
import { IconUsers } from "@/components/icons";

type Clinic = { id: string; name: string };

export default function PatientForm({ clinics, fixedClinic }: { clinics: Clinic[]; fixedClinic: boolean }) {
  const [state, action] = useActionState(createPatient, undefined);
  const toast = useToast();
  const lastShown = useRef<typeof state>(undefined);
  const showClinic = !fixedClinic && clinics.length > 0;

  const validators = useMemo<FieldValidators>(() => {
    const v: FieldValidators = {
      name: (value) => {
        const trimmed = value.trim();
        if (!trimmed) return "Informe o nome do paciente.";
        if (trimmed.length < 2) return "Nome muito curto.";
        return null;
      },
      phone: (value) => {
        const raw = value.trim();
        if (!raw) return null; // WhatsApp is optional
        const digits = raw.replace(/\D/g, "");
        if (digits.length < 10) return "WhatsApp incompleto. Inclua DDD e número.";
        if (digits.length > 13) return "Número de WhatsApp longo demais.";
        return null;
      },
    };
    if (showClinic) {
      v.clinicId = (value) => (value ? null : "Selecione a clínica.");
    }
    return v;
  }, [showClinic]);

  const { validateAll, reset, fieldProps, errorFor, formRef } = useInlineValidation(validators);

  // Aviso de alterações não salvas: marca sujo ao digitar, limpa ao salvar.
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success("Paciente cadastrado.");
      formRef.current?.reset();
      reset();
      setDirty(false);
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, toast, reset, formRef]);

  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      onInput={() => { if (!dirty) setDirty(true); }}
      onSubmit={(e) => {
        if (!validateAll()) e.preventDefault();
      }}
      className="card card-pad space-y-3"
    >
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconUsers className="h-4 w-4" /></span>
        <h2 className="text-sm font-semibold text-ink">Novo paciente</h2>
      </div>

      <div>
        <label className="label" htmlFor="pf-name">Nome completo</label>
        <input id="pf-name" name="name" type="text" required placeholder="Ex.: Maria Silva" className="input" {...fieldProps("name")} />
        <FieldError id="name-error" message={errorFor("name")} />
      </div>

      <div>
        <label className="label" htmlFor="pf-phone">WhatsApp</label>
        <input id="pf-phone" name="phone" type="tel" inputMode="tel" placeholder="Ex.: 5562999990001" className="input" {...fieldProps("phone")} />
        <FieldError id="phone-error" message={errorFor("phone")} />
      </div>

      {showClinic ? (
        <div>
          <label className="label" htmlFor="pf-clinic">Clínica</label>
          <select id="pf-clinic" name="clinicId" required defaultValue="" className="select" {...fieldProps("clinicId")}>
            <option value="" disabled>Selecione a clínica</option>
            {clinics.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <FieldError id="clinicId-error" message={errorFor("clinicId")} />
        </div>
      ) : null}

      <div>
        <label className="label" htmlFor="pf-notes">Observações</label>
        <textarea id="pf-notes" name="notes" placeholder="Opcional" rows={2} className="textarea" />
      </div>

      <SubmitButton className="btn btn-primary w-full" pendingLabel="Salvando...">Cadastrar</SubmitButton>
    </form>
  );
}
