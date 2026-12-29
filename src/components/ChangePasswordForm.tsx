"use client";

import { useActionState, useEffect, useState, type ComponentProps } from "react";
import { changeOwnPassword, type AccountState } from "@/lib/actions/account";
import { IconLock, IconCheck } from "@/components/icons";
import { FieldError } from "@/components/ui/FieldError";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { Spinner } from "@/components/ui/SubmitButton";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";

// Validação inline (§136) casando com o servidor (changeOwnPassword): senha atual
// obrigatória, nova com ao menos 8 caracteres e diferente da atual, e confirmação
// igual à nova. A correção da senha atual só o servidor verifica (precisa do hash).
const validators: FieldValidators = {
  current: (v) => (v ? null : "Informe a senha atual."),
  next: (v, all) => {
    if (v.length < 8) return "A nova senha deve ter ao menos 8 caracteres.";
    if (v && v === all.current) return "A nova senha deve ser diferente da atual.";
    return null;
  },
  confirm: (v, all) => {
    if (!v) return "Confirme a nova senha.";
    return v === all.next ? null : "A confirmação não confere com a nova senha.";
  },
};

// Campo de senha rotulado: reusa o ui/PasswordInput (mostrar/ocultar) e acrescenta
// rótulo + FieldError. Antes este arquivo tinha um toggle de olho próprio (duplicado
// do PasswordInput); agora há uma única fonte da verdade para o affordance de senha.
function PasswordField({
  name,
  label,
  autoComplete,
  fieldProps,
  error,
}: {
  name: string;
  label: string;
  autoComplete: string;
  fieldProps?: ComponentProps<"input">;
  error?: string | null;
}) {
  return (
    <div>
      <label htmlFor={name} className="label">
        {label}
      </label>
      <PasswordInput
        id={name}
        name={name}
        autoComplete={autoComplete}
        required
        placeholder="••••••••"
        {...fieldProps}
      />
      <FieldError id={`${name}-error`} message={error ?? undefined} />
    </div>
  );
}

export default function ChangePasswordForm() {
  const [state, action, pending] = useActionState<AccountState, FormData>(changeOwnPassword, undefined);
  const { validateAll, reset: resetValidation, fieldProps, errorFor, formRef } = useInlineValidation(validators);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);

  useEffect(() => {
    if (state?.ok) {
      formRef.current?.reset();
      resetValidation();
      setDirty(false);
    }
  }, [state, formRef, resetValidation]);

  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      onInput={() => { if (!dirty) setDirty(true); }}
      onSubmit={(e) => {
        if (!validateAll()) e.preventDefault();
      }}
      className="card card-pad max-w-md space-y-4"
    >
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand">
          <IconLock className="h-4 w-4" />
        </span>
        <h2 className="text-sm font-semibold text-ink">Alterar senha</h2>
      </div>

      <PasswordField name="current" label="Senha atual" autoComplete="current-password" fieldProps={fieldProps("current")} error={errorFor("current")} />
      <PasswordField name="next" label="Nova senha" autoComplete="new-password" fieldProps={fieldProps("next", "pwd-next-hint")} error={errorFor("next")} />
      <PasswordField name="confirm" label="Confirmar nova senha" autoComplete="new-password" fieldProps={fieldProps("confirm")} error={errorFor("confirm")} />

      <p id="pwd-next-hint" className="text-[11px] text-faint">Use ao menos 8 caracteres. A nova senha deve ser diferente da atual.</p>

      {state?.error ? (
        <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>
      ) : null}
      {state?.ok ? (
        <p className="anim-field flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success">
          <IconCheck className="h-4 w-4" /> Senha alterada.
        </p>
      ) : null}

      <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-primary">
        {pending && <Spinner className="mr-2" />}
        {pending ? "Salvando..." : "Alterar senha"}
      </button>
    </form>
  );
}
