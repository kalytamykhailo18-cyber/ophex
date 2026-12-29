"use client";

import { useActionState, useEffect, useId, useMemo, useRef, useState } from "react";
import { updatePatientDetails, setConsent, type PatientState } from "@/lib/actions/patients";
import { formatPhone, clinicTodayISO } from "@/lib/format";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FieldError } from "@/components/ui/FieldError";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";
import { isValidCPF, looksLikeEmail, phoneError } from "@/lib/client-validators";

export type PatientDetails = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  document: string | null;
  birthDate: string | null;
  payerType: "private" | "insurance";
  insuranceName: string | null;
  responsibleName: string | null;
  responsiblePhone: string | null;
  consentStatus: "unknown" | "granted" | "withdrawn";
};

function maskCpf(d: string | null): string {
  if (!d) return "—";
  const s = d.replace(/\D/g, "");
  if (s.length !== 11) return d;
  return `${s.slice(0, 3)}.${s.slice(3, 6)}.${s.slice(6, 9)}-${s.slice(9)}`;
}

const CONSENT = {
  unknown: { label: "Consentimento não informado", cls: "bg-surface-2 text-muted" },
  granted: { label: "Consentimento concedido", cls: "bg-success-50 text-success" },
  withdrawn: { label: "Consentimento retirado", cls: "bg-danger-50 text-danger" },
} as const;

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-1.5">
      <span className="text-sm text-muted">{label}</span>
      <span className="text-right text-sm font-medium text-ink">{value}</span>
    </div>
  );
}

function ConsentPanel({ id, status, canEdit }: { id: string; status: PatientDetails["consentStatus"]; canEdit: boolean }) {
  const c = CONSENT[status];
  return (
    <div className="card card-pad">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Consentimento (LGPD)</div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${c.cls}`}>{c.label}</span>
        {canEdit ? (
          <div className="flex gap-2">
            <form action={setConsent}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="status" value="granted" />
              <SubmitButton className="btn btn-sm btn-outline disabled:opacity-40" pendingLabel="Registrando..." disabled={status === "granted"}>
                Registrar
              </SubmitButton>
            </form>
            <form action={setConsent}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="status" value="withdrawn" />
              <SubmitButton className="btn btn-sm btn-outline disabled:opacity-40" pendingLabel="Retirando..." disabled={status === "withdrawn"}>
                Retirar
              </SubmitButton>
            </form>
          </div>
        ) : null}
      </div>
      {status === "withdrawn" ? (
        <p className="mt-2 text-xs text-danger">Envios ao paciente devem ser bloqueados enquanto o consentimento estiver retirado.</p>
      ) : null}
    </div>
  );
}

export default function PatientDetailsForm({ patient, canEdit }: { patient: PatientDetails; canEdit: boolean }) {
  const [state, action] = useActionState<PatientState, FormData>(updatePatientDetails, undefined);
  const [payer, setPayer] = useState(patient.payerType);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  const toast = useToast();
  const lastShown = useRef<PatientState>(undefined);

  const validators = useMemo<FieldValidators>(
    () => ({
      name: (value) => {
        const t = value.trim();
        if (!t) return "Informe o nome.";
        if (t.length < 2) return "Informe o nome.";
        return null;
      },
      phone: (value) => phoneError(value),
      email: (value) => (!value.trim() || looksLikeEmail(value) ? null : "E-mail inválido."),
      document: (value) => (!value.trim() || isValidCPF(value) ? null : "CPF inválido."),
      responsiblePhone: (value) => phoneError(value, { label: "telefone do responsável" }),
    }),
    [],
  );
  const uid = useId();
  const { validateAll, reset: resetValidation, fieldProps, errorFor, errorId, formRef } = useInlineValidation(validators, `${uid}-`);

  useEffect(() => {
    // keep the insurance toggle in sync if the server round-trips a change
    setPayer(patient.payerType);
  }, [patient.payerType]);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success("Dados atualizados.");
      resetValidation();
      setDirty(false);
    } else if (state.error) toast.error(state.error);
  }, [state, toast, resetValidation]);

  if (!canEdit) {
    return (
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="card card-pad">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">Dados cadastrais</div>
          <div className="mt-2 divide-y divide-line">
            <Row label="Nome" value={patient.name} />
            <Row label="Telefone" value={patient.phone ? formatPhone(patient.phone) : "—"} />
            <Row label="E-mail" value={patient.email || "—"} />
            <Row label="CPF" value={maskCpf(patient.document)} />
            <Row label="Nascimento" value={patient.birthDate ? new Date(patient.birthDate).toLocaleDateString("pt-BR", { timeZone: "UTC" }) : "—"} />
            <Row label="Pagamento" value={patient.payerType === "insurance" ? `Convênio${patient.insuranceName ? ` (${patient.insuranceName})` : ""}` : "Particular"} />
            {patient.responsibleName ? <Row label="Responsável" value={patient.responsibleName} /> : null}
          </div>
        </div>
        <ConsentPanel id={patient.id} status={patient.consentStatus} canEdit={false} />
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <form
        ref={formRef}
        action={action}
        noValidate
        onChange={() => { if (!dirty) setDirty(true); }}
        onSubmit={(e) => {
          if (!validateAll()) e.preventDefault();
        }}
        className="card card-pad space-y-3"
      >
        <input type="hidden" name="id" value={patient.id} />
        <div>
          <label htmlFor="d-name" className="label">Nome</label>
          <input id="d-name" name="name" defaultValue={patient.name} required className="input" {...fieldProps("name")} />
          <FieldError id={errorId("name")} message={errorFor("name")} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="d-phone" className="label">Telefone</label>
            <input id="d-phone" name="phone" defaultValue={patient.phone ?? ""} className="input" placeholder="(11) 90000-0000" {...fieldProps("phone")} />
            <FieldError id={errorId("phone")} message={errorFor("phone")} />
          </div>
          <div>
            <label htmlFor="d-email" className="label">E-mail</label>
            <input id="d-email" name="email" type="email" defaultValue={patient.email ?? ""} className="input" {...fieldProps("email")} />
            <FieldError id={errorId("email")} message={errorFor("email")} />
          </div>
          <div>
            <label htmlFor="d-doc" className="label">CPF</label>
            <input id="d-doc" name="document" defaultValue={patient.document ?? ""} className="input" placeholder="000.000.000-00" {...fieldProps("document")} />
            <FieldError id={errorId("document")} message={errorFor("document")} />
          </div>
          <div>
            <label htmlFor="d-birth" className="label">Nascimento</label>
            <input id="d-birth" name="birthDate" type="date" max={clinicTodayISO()} defaultValue={patient.birthDate ?? ""} className="input" />
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="d-payer" className="label">Pagamento</label>
            <select
              id="d-payer"
              name="payerType"
              value={payer}
              onChange={(e) => setPayer(e.target.value as PatientDetails["payerType"])}
              className="select"
            >
              <option value="private">Particular</option>
              <option value="insurance">Convênio</option>
            </select>
          </div>
          {payer === "insurance" ? (
            <div className="anim-field">
              <label htmlFor="d-ins" className="label">Convênio</label>
              <input id="d-ins" name="insuranceName" defaultValue={patient.insuranceName ?? ""} className="input" />
            </div>
          ) : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="d-resp" className="label">Responsável (se menor)</label>
            <input id="d-resp" name="responsibleName" defaultValue={patient.responsibleName ?? ""} className="input" />
          </div>
          <div>
            <label htmlFor="d-respphone" className="label">Telefone do responsável</label>
            <input id="d-respphone" name="responsiblePhone" defaultValue={patient.responsiblePhone ?? ""} className="input" {...fieldProps("responsiblePhone")} />
            <FieldError id={errorId("responsiblePhone")} message={errorFor("responsiblePhone")} />
          </div>
        </div>

        <div className="flex justify-end">
          <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar dados</SubmitButton>
        </div>
      </form>

      <ConsentPanel id={patient.id} status={patient.consentStatus} canEdit={true} />
    </div>
  );
}
