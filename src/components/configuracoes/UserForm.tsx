"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createUser, updateUser, type RoleState } from "@/lib/actions/roles";
import { IconPlus, IconUsers } from "@/components/icons";

type Clinic = { id: string; name: string };
type CustomRole = { id: string; name: string };
type Member = {
  id: string;
  name: string;
  email: string;
  role: string;
  customRoleId: string | null;
  clinicId: string | null;
  active: boolean;
};

const BASE_ROLES: { value: string; label: string; hint: string }[] = [
  { value: "admin", label: "Administrador", hint: "Acesso total, inclusive administração." },
  { value: "manager", label: "Gerente", hint: "Opera todos os módulos, sem administração." },
  { value: "doctor", label: "Médico", hint: "Agenda e prontuário; assina atendimentos." },
  { value: "secretary", label: "Secretária", hint: "Recepção: agenda, pacientes, funil, mensagens e financeiro." },
];

export default function UserForm({
  clinics,
  customRoles,
  canAssignOwner,
  member,
  isSelf,
}: {
  clinics: Clinic[];
  customRoles: CustomRole[];
  canAssignOwner: boolean;
  member?: Member;
  isSelf?: boolean;
}) {
  const editing = !!member;
  const [state, action, pending] = useActionState<RoleState, FormData>(
    editing ? updateUser : createUser,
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

  const roleOptions = canAssignOwner || member?.role === "owner"
    ? [{ value: "owner", label: "Dono", hint: "Dono da conta: sempre com acesso total." }, ...BASE_ROLES]
    : BASE_ROLES;

  if (!editing && !open) {
    return (
      <button onClick={() => setOpen(true)} className="btn btn-primary">
        <IconPlus className="h-4 w-4" /> Adicionar membro
      </button>
    );
  }

  if (editing && !open) {
    return (
      <div className="flex shrink-0 items-center gap-2">
        {isSelf ? (
          <span className="text-[11px] text-faint">Sua conta</span>
        ) : (
          <button onClick={() => setOpen(true)} className="btn btn-outline">
            Editar acesso
          </button>
        )}
      </div>
    );
  }

  return (
    <form ref={ref} action={action} className="card card-pad space-y-4">
      {editing ? <input type="hidden" name="id" value={member!.id} /> : null}
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand">
          <IconUsers className="h-4 w-4" />
        </span>
        <h3 className="text-sm font-semibold text-ink">
          {editing ? `Editar ${member!.name}` : "Novo membro da equipe"}
        </h3>
      </div>

      {!editing ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Nome</label>
              <input name="name" required placeholder="Nome completo" className="input" />
            </div>
            <div>
              <label className="label">E-mail</label>
              <input name="email" type="email" required placeholder="email@clinica.com" className="input" />
            </div>
          </div>
          <div>
            <label className="label">Senha provisória</label>
            <input
              name="password"
              type="password"
              required
              minLength={8}
              placeholder="Ao menos 8 caracteres"
              className="input"
            />
            <p className="mt-1 text-[11px] text-faint">
              O membro usa esta senha no primeiro acesso e pode trocá-la depois.
            </p>
          </div>
        </>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Cargo (papel-base)</label>
          <select name="role" defaultValue={member?.role ?? "secretary"} className="select">
            {roleOptions.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="label">Papel personalizado (opcional)</label>
          <select name="customRoleId" defaultValue={member?.customRoleId ?? ""} className="select">
            <option value="">Usar permissões padrão do cargo</option>
            {customRoles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[11px] text-faint">
            Quando definido, as permissões do papel personalizado valem no lugar das padrão.
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Clínica</label>
          <select name="clinicId" defaultValue={member?.clinicId ?? ""} className="select">
            <option value="">Todas as clínicas</option>
            {clinics.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        {editing ? (
          <div className="flex items-end">
            <label className="flex cursor-pointer items-center gap-2 py-2.5">
              <input
                type="checkbox"
                name="active"
                defaultChecked={member!.active}
                className="h-4 w-4 accent-[var(--brand)]"
              />
              <span className="text-sm text-ink">Conta ativa</span>
            </label>
          </div>
        ) : null}
      </div>

      {editing ? (
        <div>
          <label className="label">Redefinir senha (opcional)</label>
          <input
            name="password"
            type="password"
            minLength={8}
            autoComplete="new-password"
            placeholder="Deixe em branco para manter a senha atual"
            className="input"
          />
          <p className="mt-1 text-[11px] text-faint">
            Preencha apenas para definir uma nova senha provisória para este membro.
          </p>
        </div>
      ) : null}

      {state?.error ? (
        <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>
      ) : null}

      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="btn btn-primary">
          {pending ? "Salvando..." : editing ? "Salvar alterações" : "Adicionar membro"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-outline">
          Cancelar
        </button>
      </div>
    </form>
  );
}
