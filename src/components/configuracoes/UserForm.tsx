"use client";

import { useActionState, useEffect, useId, useMemo, useRef, useState } from "react";
import { createUser, updateUser, type RoleState } from "@/lib/actions/roles";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { FieldError } from "@/components/ui/FieldError";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";
import { looksLikeEmail } from "@/lib/client-validators";
import { IconPlus, IconUsers } from "@/components/icons";

type Clinic = { id: string; name: string };
type CustomRole = { id: string; name: string; assignable: boolean };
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
  const [state, action] = useActionState<RoleState, FormData>(
    editing ? updateUser : createUser,
    undefined,
  );
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const lastShown = useRef<RoleState>(undefined);

  const validators = useMemo<FieldValidators>(() => {
    const v: FieldValidators = {};
    if (editing) {
      // On edit, password is optional (blank keeps the current one).
      v.password = (value) => (!value || value.length >= 8 ? null : "A nova senha deve ter ao menos 8 caracteres.");
    } else {
      v.name = (value) => (value.trim().length >= 2 ? null : "Informe o nome.");
      v.email = (value) => (!value.trim() ? "Informe o e-mail." : looksLikeEmail(value) ? null : "E-mail inválido.");
      v.password = (value) => (value.length >= 8 ? null : "A senha deve ter ao menos 8 caracteres.");
    }
    return v;
  }, [editing]);
  const uid = useId();
  const { validateAll, reset: resetValidation, fieldProps, errorFor, errorId, formRef } = useInlineValidation(validators, `${uid}-`);
  // Focus the form container, not the first field: the first field is a
  // required input whose onBlur validation would fire (and insert an error that
  // shifts layout) the instant focus left it to click Cancel. Landing on the
  // container lets the screen reader announce the heading and the user tab in.
  const { triggerRef } = useRevealFocus(open, formRef, { focusPanel: true, onClose: () => { setOpen(false); setDirty(false); } });
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(open && dirty);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success(editing ? "Acesso atualizado." : "Membro adicionado.");
      setOpen(false);
      setDirty(false);
      if (!editing) {
        formRef.current?.reset();
        resetValidation();
      }
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, editing, toast, resetValidation, formRef]);

  const roleOptions = canAssignOwner || member?.role === "owner"
    ? [{ value: "owner", label: "Dono", hint: "Dono da conta: sempre com acesso total." }, ...BASE_ROLES]
    : BASE_ROLES;

  if (!editing && !open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-primary">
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
          <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-outline">
            Editar acesso
          </button>
        )}
      </div>
    );
  }

  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      tabIndex={-1}
      aria-labelledby={`${uid}-heading`}
      onChange={() => { if (!dirty) setDirty(true); }}
      onSubmit={(e) => {
        if (!validateAll()) e.preventDefault();
      }}
      className="anim-field card card-pad space-y-4 outline-none"
    >
      {editing ? <input type="hidden" name="id" value={member!.id} /> : null}
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand">
          <IconUsers className="h-4 w-4" />
        </span>
        <h3 id={`${uid}-heading`} className="text-sm font-semibold text-ink">
          {editing ? `Editar ${member!.name}` : "Novo membro da equipe"}
        </h3>
      </div>

      {!editing ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="label">Nome</label>
              <input name="name" required placeholder="Nome completo" className="input" {...fieldProps("name")} />
              <FieldError id={errorId("name")} message={errorFor("name")} />
            </div>
            <div>
              <label className="label">E-mail</label>
              <input name="email" type="email" required placeholder="email@clinica.com" className="input" {...fieldProps("email")} />
              <FieldError id={errorId("email")} message={errorFor("email")} />
            </div>
          </div>
          <div>
            <label className="label">Senha provisória</label>
            <PasswordInput
              name="password"
              required
              minLength={8}
              placeholder="Ao menos 8 caracteres"
              {...fieldProps("password", "user-pwd-hint-new")}
            />
            <FieldError id={errorId("password")} message={errorFor("password")} />
            <p id="user-pwd-hint-new" className="mt-1 text-[11px] text-faint">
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
          <select name="customRoleId" defaultValue={member?.customRoleId ?? ""} className="select" aria-describedby="user-customrole-hint">
            <option value="">Usar permissões padrão do cargo</option>
            {customRoles
              // Só papéis que o ator pode conceder; mantém o que o membro já tem
              // (para não sumir na edição), espelhando a isenção keepId do servidor.
              .filter((r) => r.assignable || r.id === member?.customRoleId)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
          </select>
          <p id="user-customrole-hint" className="mt-1 text-[11px] text-faint">
            Quando definido, as permissões do papel personalizado valem no lugar das padrão.
          </p>
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {clinics.length > 1 ? (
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
        ) : (
          // Empresa com uma só unidade: o seletor não oferece escolha real,
          // então fica oculto. Preserva o vínculo atual para não zerá-lo ao editar.
          <input type="hidden" name="clinicId" value={member?.clinicId ?? ""} />
        )}
        {editing ? (
          <div className="flex items-end">
            <label className="flex cursor-pointer items-center gap-2 py-2.5">
              <input
                type="checkbox"
                name="active"
                defaultChecked={member!.active}
                className="h-4 w-4 accent-brand"
              />
              <span className="text-sm text-ink">Conta ativa</span>
            </label>
          </div>
        ) : null}
      </div>

      {editing ? (
        <div>
          <label className="label">Redefinir senha (opcional)</label>
          <PasswordInput
            name="password"
            minLength={8}
            autoComplete="new-password"
            placeholder="Deixe em branco para manter a senha atual"
            {...fieldProps("password", "user-pwd-hint-reset")}
          />
          <FieldError id={errorId("password")} message={errorFor("password")} />
          <p id="user-pwd-hint-reset" className="mt-1 text-[11px] text-faint">
            Preencha apenas para definir uma nova senha provisória para este membro.
          </p>
        </div>
      ) : null}

      <div className="flex gap-2">
        <SubmitButton className="btn btn-primary" pendingLabel="Salvando...">
          {editing ? "Salvar alterações" : "Adicionar membro"}
        </SubmitButton>
        <button type="button" onClick={() => { setOpen(false); setDirty(false); }} className="btn btn-outline">
          Cancelar
        </button>
      </div>
    </form>
  );
}
