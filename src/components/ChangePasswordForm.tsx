"use client";

import { useActionState, useEffect, useState, type ComponentProps } from "react";
import { changeOwnPassword, type AccountState } from "@/lib/actions/account";
import { IconLock, IconCheck } from "@/components/icons";
import { FieldError } from "@/components/ui/FieldError";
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

// Campo de senha com botão de mostrar/ocultar (olho), conforme a especificação de UX.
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
  const [show, setShow] = useState(false);
  return (
    <div>
      <label htmlFor={name} className="label">
        {label}
      </label>
      <div className="relative">
        <input
          id={name}
          name={name}
          type={show ? "text" : "password"}
          autoComplete={autoComplete}
          required
          className="input pr-10"
          placeholder="••••••••"
          {...fieldProps}
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? "Ocultar senha" : "Mostrar senha"}
          aria-pressed={show}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-faint transition-colors hover:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
        >
          <EyeIcon off={show} />
        </button>
      </div>
      <FieldError id={`${name}-error`} message={error ?? undefined} />
    </div>
  );
}

function EyeIcon({ off }: { off: boolean }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-[18px] w-[18px]">
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="12" cy="12" r="3" />
      {off ? <path d="M4 4l16 16" strokeLinecap="round" /> : null}
    </svg>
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
        <p className="flex items-center gap-1.5 rounded-lg bg-success-50 px-3 py-2 text-sm text-success">
          <IconCheck className="h-4 w-4" /> Senha alterada.
        </p>
      ) : null}

      <button type="submit" disabled={pending} className="btn btn-primary">
        {pending ? "Salvando..." : "Alterar senha"}
      </button>
    </form>
  );
}
