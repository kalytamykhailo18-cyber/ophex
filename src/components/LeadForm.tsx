"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { createLead } from "@/lib/actions/assignment";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FieldError } from "@/components/ui/FieldError";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";

export default function LeadForm({
  assignmentLabel,
  clinics = [],
  showClinic = false,
}: {
  assignmentLabel: string;
  clinics?: { id: string; name: string }[];
  showClinic?: boolean;
}) {
  const validators = useMemo<FieldValidators>(
    () => ({
      name: (value) => (value.trim() ? null : "Informe o nome do contato."),
      phone: (value) => {
        const raw = value.trim();
        if (!raw) return "Informe o telefone do contato.";
        const digits = raw.replace(/\D/g, "");
        if (digits.length < 10) return "Telefone incompleto. Inclua DDD e número.";
        if (digits.length > 13) return "Número de telefone longo demais.";
        return null;
      },
    }),
    [],
  );

  const { validateAll, fieldProps, errorFor, formRef } = useInlineValidation(validators);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);

  return (
    <form
      ref={formRef}
      action={createLead}
      noValidate
      onInput={() => { if (!dirty) setDirty(true); }}
      onSubmit={(e) => {
        if (!validateAll()) e.preventDefault();
      }}
      className="card card-pad space-y-3"
      data-lead-form
    >
      <div>
        <label className="mb-1 block text-xs font-medium text-muted" htmlFor="name">Nome do contato</label>
        <input id="name" name="name" type="text" className="input w-full" placeholder="Ex.: Maria Oliveira" aria-label="Nome do contato" {...fieldProps("name")} />
        <FieldError id="name-error" message={errorFor("name")} />
      </div>
      <div>
        <label className="mb-1 block text-xs font-medium text-muted" htmlFor="phone">Telefone</label>
        <input id="phone" name="phone" type="text" inputMode="tel" className="input w-full" placeholder="(11) 90000-0000" aria-label="Telefone" {...fieldProps("phone")} />
        <FieldError id="phone-error" message={errorFor("phone")} />
      </div>
      {showClinic && clinics.length > 1 ? (
        <div>
          <label className="mb-1 block text-xs font-medium text-muted" htmlFor="clinicId">Unidade</label>
          <select id="clinicId" name="clinicId" defaultValue={clinics[0]?.id ?? ""} className="select w-full" aria-label="Unidade" data-lead-clinic>
            {clinics.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
      ) : null}
      <p className="text-xs text-faint">Distribuição atual: {assignmentLabel}. <Link href="/configuracoes/distribuicao" className="text-brand">Alterar</Link></p>
      <SubmitButton className="btn btn-primary" pendingLabel="Registrando...">Registrar contato</SubmitButton>
    </form>
  );
}
