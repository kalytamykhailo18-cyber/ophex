"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { changeOwnPassword, type AccountState } from "@/lib/actions/account";
import { IconLock, IconCheck } from "@/components/icons";

// Campo de senha com botão de mostrar/ocultar (olho), conforme a especificação de UX.
function PasswordField({
  name,
  label,
  autoComplete,
}: {
  name: string;
  label: string;
  autoComplete: string;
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
        />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          aria-label={show ? "Ocultar senha" : "Mostrar senha"}
          aria-pressed={show}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-faint hover:text-muted"
        >
          <EyeIcon off={show} />
        </button>
      </div>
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
  const ref = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) ref.current?.reset();
  }, [state]);

  return (
    <form ref={ref} action={action} className="card card-pad max-w-md space-y-4">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand">
          <IconLock className="h-4 w-4" />
        </span>
        <h2 className="text-sm font-semibold text-ink">Alterar senha</h2>
      </div>

      <PasswordField name="current" label="Senha atual" autoComplete="current-password" />
      <PasswordField name="next" label="Nova senha" autoComplete="new-password" />
      <PasswordField name="confirm" label="Confirmar nova senha" autoComplete="new-password" />

      <p className="text-[11px] text-faint">Use ao menos 8 caracteres. A nova senha deve ser diferente da atual.</p>

      {state?.error ? (
        <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>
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
