"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { addService, updateService, setServiceActive, type ServiceState } from "@/lib/actions/services";
import { brl } from "@/lib/format";
import { IconCheck } from "@/components/icons";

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

function Feedback({ state }: { state: ServiceState }) {
  if (state?.error) return <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>;
  if (state?.ok) return <p className="flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success"><IconCheck className="h-4 w-4" /> Salvo.</p>;
  return null;
}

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
  const [state, action, pending] = useActionState<ServiceState, FormData>(editing ? updateService : addService, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) {
      if (editing) onDone?.();
      else ref.current?.reset();
    }
  }, [state, editing, onDone]);

  const assignedSet = new Set(assigned ?? []);

  return (
    <form ref={ref} action={action} className="space-y-3">
      {editing ? <input type="hidden" name="serviceId" value={service!.id} /> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Nome</label>
          <input name="name" type="text" required defaultValue={service?.name ?? ""} placeholder="Ex.: Consulta ortopédica" className="input" />
        </div>
        <div>
          <label className="label">Categoria</label>
          <input name="category" type="text" defaultValue={service?.category ?? ""} placeholder="Opcional (ex.: Consultas)" className="input" />
        </div>
        <div>
          <label className="label">Duração (min)</label>
          <input name="durationMin" type="number" min={5} max={600} required defaultValue={service?.durationMin ?? 30} className="input" />
        </div>
        <div>
          <label className="label">Pré-pagamento</label>
          <select name="prepayRule" defaultValue={service?.prepayRule ?? "none"} className="select">
            <option value="none">Sem pré-pagamento</option>
            <option value="optional">Opcional</option>
            <option value="required">Exigido</option>
          </select>
        </div>
        <div>
          <label className="label">Preço particular (R$)</label>
          <input name="price" type="text" inputMode="decimal" defaultValue={reais(service?.priceCents ?? 0)} placeholder="0,00" className="input" />
        </div>
        <div>
          <label className="label">Preço convênio (R$)</label>
          <input name="insurancePrice" type="text" inputMode="decimal" defaultValue={reais(service?.insurancePriceCents ?? null)} placeholder="Opcional" className="input" />
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" name="requiresConsent" value="1" defaultChecked={service?.requiresConsent ?? false} className="h-4 w-4 rounded border-line-strong" />
        Exige termo de consentimento ao registrar o procedimento
      </label>

      <div>
        <label className="label">Profissionais que realizam</label>
        {doctors.length === 0 ? (
          <p className="text-xs text-faint">Nenhum profissional cadastrado.</p>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1.5">
            {doctors.map((d) => (
              <label key={d.id} className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" name="professionals" value={d.id} defaultChecked={assignedSet.has(d.id)} className="h-4 w-4 rounded border-line-strong" />
                {d.name}
              </label>
            ))}
          </div>
        )}
        <p className="mt-1 text-[11px] text-faint">Sem marcar ninguém, qualquer profissional pode realizar.</p>
      </div>

      <Feedback state={state} />
      <div className="flex items-center gap-2">
        <button type="submit" disabled={pending} className="btn btn-sm btn-primary">
          {pending ? "Salvando..." : editing ? "Salvar alterações" : "Adicionar serviço"}
        </button>
        {editing && onDone ? <button type="button" onClick={onDone} className="btn btn-sm btn-ghost">Cancelar</button> : null}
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
              <button type="submit" className="btn btn-sm btn-ghost">{service.active ? "Desativar" : "Reativar"}</button>
            </form>
          </div>
        </div>
      )}
    </li>
  );
}
