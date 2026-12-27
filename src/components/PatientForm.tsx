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

  // Campos controlados: com useActionState o React 19 limpa o <form> ao concluir
  // a action (mesmo em erro). Sem controlar, nome/WhatsApp sumiriam bem na hora
  // de confirmar "Cadastrar mesmo assim" num WhatsApp duplicado.
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [clinicId, setClinicId] = useState("");
  const [notes, setNotes] = useState("");
  const [force, setForce] = useState(false);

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
      setName(""); setPhone(""); setClinicId(""); setNotes(""); setForce(false);
      setDirty(false);
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, toast, reset, formRef]);

  // A action pede confirmação para WhatsApp já cadastrado; revelamos a caixa.
  const needsForce = !!state?.error && /mesmo assim/i.test(state.error);
  const nameFp = fieldProps("name");
  const phoneFp = fieldProps("phone");
  const clinicFp = showClinic ? fieldProps("clinicId") : null;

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
        <input id="pf-name" name="name" type="text" required placeholder="Ex.: Maria Silva" className="input" {...nameFp} value={name} onChange={(e) => { setName(e.target.value); nameFp.onChange(e); }} />
        <FieldError id="name-error" message={errorFor("name")} />
      </div>

      <div>
        <label className="label" htmlFor="pf-phone">WhatsApp</label>
        <input id="pf-phone" name="phone" type="tel" inputMode="tel" placeholder="Ex.: 5562999990001" className="input" {...phoneFp} value={phone} onChange={(e) => { setPhone(e.target.value); setForce(false); phoneFp.onChange(e); }} />
        <FieldError id="phone-error" message={errorFor("phone")} />
      </div>

      {showClinic ? (
        <div>
          <label className="label" htmlFor="pf-clinic">Clínica</label>
          <select id="pf-clinic" name="clinicId" required className="select" {...clinicFp} value={clinicId} onChange={(e) => { setClinicId(e.target.value); clinicFp?.onChange(e); }}>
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
        <textarea id="pf-notes" name="notes" placeholder="Opcional" rows={2} className="textarea" value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>

      {needsForce && (
        <label className="anim-field flex items-start gap-2 rounded-lg bg-warn-50 px-3 py-2 text-xs text-warn" data-patient-force>
          <input type="checkbox" name="force" value="1" checked={force} onChange={(e) => setForce(e.target.checked)} className="mt-0.5" />
          <span>Já existe um contato com este WhatsApp. Cadastrar mesmo assim cria um contato separado (use só se for outra pessoa).</span>
        </label>
      )}

      <SubmitButton className="btn btn-primary w-full" pendingLabel="Salvando...">Cadastrar</SubmitButton>
    </form>
  );
}
