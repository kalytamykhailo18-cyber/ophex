"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { signupAction } from "@/lib/actions/signup";
import { IconActivity, IconCheck } from "@/components/icons";
import { Spinner } from "@/components/ui/SubmitButton";
import { PasswordInput } from "@/components/ui/PasswordInput";

function strength(pw: string): { score: number; label: string; cls: string } {
  let s = 0;
  if (pw.length >= 8) s++;
  if (pw.length >= 12) s++;
  if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) s++;
  if (/\d/.test(pw)) s++;
  if (/[^A-Za-z0-9]/.test(pw)) s++;
  if (pw.length === 0) return { score: 0, label: "", cls: "" };
  if (s <= 2) return { score: 1, label: "Senha fraca", cls: "bg-danger" };
  if (s === 3) return { score: 2, label: "Senha razoável", cls: "bg-warn" };
  return { score: 3, label: "Senha forte", cls: "bg-success" };
}

export default function SignupPage() {
  const [state, action, pending] = useActionState(signupAction, undefined);
  const [pw, setPw] = useState("");
  const st = strength(pw);
  const tooShort = pw.length > 0 && pw.length < 8;

  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <div className="relative hidden flex-col justify-between overflow-hidden bg-brand p-12 text-white lg:flex">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.14]"
          style={{
            backgroundImage:
              "radial-gradient(circle at 20% 15%, #ffffff 0, transparent 38%), radial-gradient(circle at 85% 80%, #0ea5a4 0, transparent 42%)",
          }}
        />
        <div className="relative flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/15 backdrop-blur">
            <IconActivity className="h-5 w-5" />
          </span>
          <span className="font-display text-lg font-extrabold tracking-tight">Ophex</span>
        </div>
        <div className="relative max-w-sm">
          <h2 className="font-display text-3xl font-bold leading-tight">
            Comece a organizar a sua clínica hoje.
          </h2>
          <ul className="mt-6 space-y-3 text-sm text-white/85">
            {[
              "Crie a conta da clínica em um minuto",
              "Configure tudo você mesmo, sem programador",
              "Teste gratuito, sem cartão",
            ].map((t) => (
              <li key={t} className="flex items-center gap-2.5">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent/90">
                  <IconCheck className="h-3.5 w-3.5" />
                </span>
                {t}
              </li>
            ))}
          </ul>
        </div>
        <div className="relative text-xs text-white/50">© {new Date().getFullYear()} Ophex</div>
      </div>

      <div className="flex items-center justify-center bg-canvas px-6 py-12">
        <div className="stagger w-full max-w-sm">
          <div className="mb-8 lg:hidden">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand text-white">
                <IconActivity className="h-5 w-5" />
              </span>
              <span className="font-display text-lg font-extrabold tracking-tight text-ink">Ophex</span>
            </div>
          </div>

          <h1 className="page-title">Criar conta</h1>
          <p className="page-sub">Crie a conta da sua clínica.</p>

          <form action={action} className="mt-6 space-y-4">
            <div>
              <label htmlFor="clinicName" className="label">Nome da clínica</label>
              <input id="clinicName" name="clinicName" autoFocus required minLength={2} maxLength={80} defaultValue={state?.values?.clinicName ?? ""} className="input" placeholder="Clínica Vida" />
            </div>
            <div>
              <label htmlFor="ownerName" className="label">Seu nome</label>
              <input id="ownerName" name="ownerName" required minLength={2} maxLength={80} defaultValue={state?.values?.ownerName ?? ""} className="input" placeholder="Seu nome completo" />
            </div>
            <div>
              <label htmlFor="email" className="label">Email</label>
              <input id="email" name="email" type="email" autoComplete="username" required defaultValue={state?.values?.email ?? ""} className="input" placeholder="voce@clinica.com" />
            </div>
            <div>
              <label htmlFor="password" className="label">Senha</label>
              <PasswordInput
                id="password"
                name="password"
                autoComplete="new-password"
                required
                minLength={8}
                value={pw}
                onChange={(e) => setPw(e.target.value)}
                placeholder="Ao menos 8 caracteres"
                aria-describedby="pwhint"
              />
              {pw.length > 0 ? (
                <div className="mt-2">
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
                    <div className={`h-full ${st.cls} transition-all`} style={{ width: `${(st.score / 3) * 100}%` }} />
                  </div>
                  <p id="pwhint" className={`mt-1 text-[11px] ${tooShort ? "text-danger" : "text-faint"}`}>
                    {tooShort ? "A senha deve ter ao menos 8 caracteres." : st.label}
                  </p>
                </div>
              ) : (
                <p id="pwhint" className="mt-1 text-[11px] text-faint">Use ao menos 8 caracteres.</p>
              )}
            </div>

            {state?.error ? (
              <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm font-medium text-danger">{state.error}</p>
            ) : null}

            <button type="submit" disabled={pending || tooShort} aria-busy={pending || undefined} className="btn btn-primary w-full">
              {pending ? <Spinner className="mr-2" /> : null}
              {pending ? "Criando conta..." : "Criar conta"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-muted">
            Já tem conta?{" "}
            <Link href="/login" className="link font-medium">
              Entrar
            </Link>
          </p>
        </div>
      </div>
    </main>
  );
}
