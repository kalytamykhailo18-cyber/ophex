"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createRole, updateRole, deleteRole, type RoleState } from "@/lib/actions/roles";
import { CAPABILITY_LABELS, type Capability } from "@/lib/rbac";
import CapabilityPicker from "./CapabilityPicker";
import { IconPlus, IconShield } from "@/components/icons";

type CustomRole = { id: string; name: string; capabilities: string[]; memberCount: number };

// Um mesmo componente serve para criar (sem `role`) e para editar (com `role`).
export default function RoleCard({ role }: { role?: CustomRole }) {
  const editing = !!role;
  const [state, action, pending] = useActionState<RoleState, FormData>(
    editing ? updateRole : createRole,
    undefined,
  );
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) {
      setOpen(false);
      if (!editing) ref.current?.reset();
    }
  }, [state, editing]);

  // Modo criar, recolhido.
  if (!editing && !open) {
    return (
      <button onClick={() => setOpen(true)} className="btn btn-primary">
        <IconPlus className="h-4 w-4" /> Novo papel personalizado
      </button>
    );
  }

  // Modo editar, recolhido: resumo + ações.
  if (editing && !open) {
    return (
      <div className="card card-pad">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-brand-50 text-brand">
                <IconShield className="h-4 w-4" />
              </span>
              <h3 className="text-sm font-semibold text-ink">{role!.name}</h3>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {role!.capabilities.length === 0 ? (
                <span className="text-xs text-faint">Sem permissões.</span>
              ) : (
                role!.capabilities.map((c) => (
                  <span key={c} className="rounded-md bg-surface-2 px-2 py-0.5 text-[11px] text-muted">
                    {CAPABILITY_LABELS[c as Capability]?.title ?? c}
                  </span>
                ))
              )}
            </div>
            <p className="mt-2 text-[11px] text-faint">
              {role!.memberCount === 0
                ? "Nenhum membro usa este papel."
                : role!.memberCount === 1
                  ? "1 membro usa este papel."
                  : `${role!.memberCount} membros usam este papel.`}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button onClick={() => setOpen(true)} className="btn btn-outline">
              Editar
            </button>
            <form
              action={deleteRole}
              onSubmit={(e) => {
                if (
                  !confirm(
                    "Excluir este papel? Quem o utiliza voltará às permissões padrão do cargo.",
                  )
                )
                  e.preventDefault();
              }}
            >
              <input type="hidden" name="id" value={role!.id} />
              <button type="submit" className="btn btn-outline text-danger">
                Excluir
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // Formulário aberto (criar ou editar).
  return (
    <form ref={ref} action={action} className="card card-pad space-y-4">
      {editing ? <input type="hidden" name="id" value={role!.id} /> : null}
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand">
          <IconShield className="h-4 w-4" />
        </span>
        <h3 className="text-sm font-semibold text-ink">
          {editing ? "Editar papel" : "Novo papel personalizado"}
        </h3>
      </div>

      <div>
        <label className="label">Nome do papel</label>
        <input
          name="name"
          required
          defaultValue={role?.name ?? ""}
          placeholder="Ex.: Recepção, Financeiro, Coordenação"
          className="input"
        />
      </div>

      <CapabilityPicker selected={role?.capabilities ?? []} />

      {state?.error ? (
        <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>
      ) : null}

      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="btn btn-primary">
          {pending ? "Salvando..." : editing ? "Salvar alterações" : "Criar papel"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-outline">
          Cancelar
        </button>
      </div>
    </form>
  );
}
