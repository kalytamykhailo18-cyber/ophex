"use client";

import { useActionState, useEffect, useId, useMemo, useRef, useState } from "react";
import { addService, updateService, setServiceActive, type ServiceState } from "@/lib/actions/services";
import { brl } from "@/lib/format";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FieldError } from "@/components/ui/FieldError";
import { FieldHint } from "@/components/ui/FieldHint";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";

// Mirrors moneyToCents in src/lib/actions/services.ts (that file is "use server",
// so its helpers cannot be imported here). "" => 0; invalid => null.
function moneyToCentsClient(raw: string): number | null {
  const s = raw.trim();
  if (s === "") return 0;
  let norm = s.replace(/[R$\s]/g, "");
  if (norm.includes(",")) norm = norm.replace(/\./g, "").replace(",", ".");
  const n = Number(norm);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

export type Doctor = { id: string; name: string };
export type Service = {
  id: string;
  name: string;
  category: string | null;
  durationMin: number;
  priceCents: number;
  insurancePriceCents: number | null;
  prepayRule: "none" | "optional" | "required";
  requiresConsent: boolean;
  active: boolean;
};

const PREPAY_LABEL: Record<Service["prepayRule"], string> = {
  none: "Sem pré-pagamento",
  optional: "Pré-pagamento opcional",
  required: "Pré-pagamento exigido",
};

function reais(cents: number | null): string {
  if (cents == null) return "";
  return (cents / 100).toFixed(2);
}

export function ServiceForm({
  doctors,
  service,
  assigned,
  onDone,
}: {
  doctors: Doctor[];
  service?: Service;
  assigned?: string[];
  onDone?: () => void;
}) {
  const editing = !!service;
  const [state, action] = useActionState<ServiceState, FormData>(editing ? updateService : addService, undefined);
  const toast = useToast();
  const lastShown = useRef<ServiceState>(undefined);

  const validators = useMemo<FieldValidators>(
    () => ({
      name: (value) => (value.trim() ? null : "Dê um nome ao serviço."),
      durationMin: (value) => {
        const n = Number(value);
        if (!value.trim() || !Number.isInteger(n)) return "Informe a duração em minutos.";
        if (n < 5) return "Duração mínima de 5 minutos.";
        if (n > 600) return "Duração máxima de 600 minutos.";
        return null;
      },
      prepayRule: () => null, // registered so the price validator can read it
      price: (value, all) => {
        const cents = moneyToCentsClient(value);
        if (cents == null) return "Preço particular inválido.";
        if (all.prepayRule && all.prepayRule !== "none" && cents <= 0) {
          return "Um serviço com pré-pagamento precisa de um preço particular.";
        }
        return null;
      },
      insurancePrice: (value) => {
        if (!value.trim()) return null;
        return moneyToCentsClient(value) == null ? "Preço de convênio inválido." : null;
      },
    }),
    [],
  );

  const uid = useId();
  const { validateAll, reset, fieldProps, errorFor, errorId, formRef } = useInlineValidation(validators, `${uid}-`);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success(editing ? "Alterações salvas." : "Serviço adicionado.");
      setDirty(false);
      if (editing) onDone?.();
      else {
        formRef.current?.reset();
        reset();
      }
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, editing, onDone, toast, reset, formRef]);

  const assignedSet = new Set(assigned ?? []);

  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      onChange={() => { if (!dirty) setDirty(true); }}
      onSubmit={(e) => {
        if (!validateAll()) e.preventDefault();
      }}
      className="space-y-3"
    >
      {editing ? <input type="hidden" name="serviceId" value={service!.id} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Nome</label>
          <input name="name" type="text" required autoFocus={editing} defaultValue={service?.name ?? ""} placeholder="Ex.: Consulta ortopédica" className="input" {...fieldProps("name")} />
          <FieldError id={errorId("name")} message={errorFor("name")} />
        </div>
        <div>
          <label className="label">Categoria</label>
          <input name="category" type="text" defaultValue={service?.category ?? ""} placeholder="Opcional (ex.: Consultas)" className="input" />
        </div>
        <div>
          <label className="label">Duração (min)</label>
          <input name="durationMin" type="number" min={5} max={600} required defaultValue={service?.durationMin ?? 30} className="input" {...fieldProps("durationMin")} />
          <FieldError id={errorId("durationMin")} message={errorFor("durationMin")} />
        </div>
        <div>
          <label className="label">
            Pré-pagamento
            <FieldHint label="Pré-pagamento">
              <strong>Sem:</strong> cobra depois do atendimento. <strong>Opcional:</strong> oferece o link de pagamento, mas não bloqueia. <strong>Exigido:</strong> a consulta entra como aguardando pagamento e só é confirmada após o pagamento. Ex.: exija em procedimentos estéticos.
            </FieldHint>
          </label>
          <select name="prepayRule" defaultValue={service?.prepayRule ?? "none"} className="select" {...fieldProps("prepayRule")}>
            <option value="none">Sem pré-pagamento</option>
            <option value="optional">Opcional</option>
            <option value="required">Exigido</option>
          </select>
        </div>
        <div>
          <label className="label">Preço particular (R$)</label>
          <input name="price" type="text" inputMode="decimal" defaultValue={reais(service?.priceCents ?? 0)} placeholder="0,00" className="input" {...fieldProps("price")} />
          <FieldError id={errorId("price")} message={errorFor("price")} />
        </div>
        <div>
          <label className="label">Preço convênio (R$)</label>
          <input name="insurancePrice" type="text" inputMode="decimal" defaultValue={reais(service?.insurancePriceCents ?? null)} placeholder="Opcional" className="input" {...fieldProps("insurancePrice")} />
          <FieldError id={errorId("insurancePrice")} message={errorFor("insurancePrice")} />
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" name="requiresConsent" value="1" defaultChecked={service?.requiresConsent ?? false} className="h-4 w-4 rounded border-line-strong" />
        Exige termo de consentimento ao registrar o procedimento
        <FieldHint label="Termo de consentimento">
          Quando marcado, ao registrar este procedimento no prontuário o sistema pede o termo de consentimento assinado. Use em procedimentos que exigem autorização formal do paciente.
        </FieldHint>
      </label>

      <div>
        <span id="svc-prof-label" className="label">Profissionais que realizam</span>
        {doctors.length === 0 ? (
          <p className="text-xs text-faint">Nenhum profissional cadastrado.</p>
        ) : (
          <div role="group" aria-labelledby="svc-prof-label" aria-describedby="svc-prof-hint" className="flex flex-wrap gap-x-4 gap-y-1.5">
            {doctors.map((d) => (
              <label key={d.id} className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" name="professionals" value={d.id} defaultChecked={assignedSet.has(d.id)} className="h-4 w-4 rounded border-line-strong" />
                {d.name}
              </label>
            ))}
          </div>
        )}
        <p id="svc-prof-hint" className="mt-1 text-[11px] text-faint">Sem marcar ninguém, qualquer profissional pode realizar.</p>
      </div>

      <div className="flex items-center gap-2">
        <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">
          {editing ? "Salvar alterações" : "Adicionar serviço"}
        </SubmitButton>
        {editing && onDone ? <button type="button" onClick={onDone} className="btn btn-sm btn-outline">Cancelar</button> : null}
      </div>
    </form>
  );
}

export function ServiceRow({ service, doctors, assigned }: { service: Service; doctors: Doctor[]; assigned: string[] }) {
  const [editing, setEditing] = useState(false);
  const assignedNames = doctors.filter((d) => assigned.includes(d.id)).map((d) => d.name);

  return (
    <li className={`rounded-lg border border-line px-3 py-3 ${service.active ? "" : "opacity-60"}`}>
      {editing ? (
        <ServiceForm doctors={doctors} service={service} assigned={assigned} onDone={() => setEditing(false)} />
      ) : (
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium text-ink">{service.name}</span>
              {!service.active ? <span className="badge badge-muted">Inativo</span> : null}
              <span className="text-xs text-faint">{service.durationMin} min</span>
            </div>
            <div className="mt-0.5 text-sm text-muted">
              {brl(service.priceCents)} particular
              {service.insurancePriceCents != null ? ` · ${brl(service.insurancePriceCents)} convênio` : ""}
              {" · "}{PREPAY_LABEL[service.prepayRule]}
              {service.requiresConsent ? " · exige consentimento" : ""}
            </div>
            <div className="mt-0.5 text-xs text-faint">
              {assignedNames.length > 0 ? assignedNames.join(", ") : "Qualquer profissional"}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={() => setEditing(true)} className="btn btn-sm btn-outline">Editar</button>
            <form action={setServiceActive}>
              <input type="hidden" name="serviceId" value={service.id} />
              <input type="hidden" name="active" value={service.active ? "0" : "1"} />
              <SubmitButton className="btn btn-sm btn-outline" pendingLabel={service.active ? "Desativando..." : "Reativando..."}>{service.active ? "Desativar" : "Reativar"}</SubmitButton>
            </form>
          </div>
        </div>
      )}
    </li>
  );
}
