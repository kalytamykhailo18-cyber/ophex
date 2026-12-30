"use client";

import { useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { loginAction } from "@/lib/actions/auth";
import { IconActivity, IconCheck } from "@/components/icons";
import { Spinner } from "@/components/ui/SubmitButton";
import { PasswordInput } from "@/components/ui/PasswordInput";

export default function LoginPage() {
  const [state, action, pending] = useActionState(loginAction, undefined);
  // Motivo de ter caído no login: uma sessão expirada/revogada avisa a pessoa (§73),
  // em vez de ela adivinhar por que precisa entrar de novo. Lido do query no cliente
  // (sem exigir fronteira de Suspense do useSearchParams nesta tela sem SEO).
  const [sessionMsg, setSessionMsg] = useState<string | null>(null);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("motivo") === "sessao") {
      setSessionMsg("Sua sessão expirou. Entre novamente para continuar.");
    }
  }, []);

  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      {/* Brand panel */}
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
            A gestão da sua clínica em um só lugar.
          </h2>
          <ul className="mt-6 space-y-3 text-sm text-white/85">
            {[
              "Prontuário, agenda e pacientes integrados",
              "WhatsApp, cobranças e automações",
              "Inteligência artificial com custo controlado",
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

      {/* Form */}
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

          <h1 className="page-title">Entrar</h1>
          <p className="page-sub">Acesse o painel da sua clínica.</p>

          {sessionMsg ? (
            <p role="status" aria-live="polite" className="anim-field mt-4 rounded-lg border border-warn/30 bg-warn-50 px-3 py-2 text-sm text-warn">{sessionMsg}</p>
          ) : null}

          <form action={action} className="mt-6 space-y-4">
            <div>
              <label htmlFor="email" className="label">Email</label>
              <input id="email" name="email" type="email" autoComplete="username" autoFocus required defaultValue={state?.values?.email ?? ""} className="input" placeholder="voce@clinica.com" />
            </div>
            <div>
              <label htmlFor="password" className="label">Senha</label>
              <PasswordInput id="password" name="password" autoComplete="current-password" required placeholder="••••••••" />
            </div>

            {state?.error ? (
              <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm font-medium text-danger">{state.error}</p>
            ) : null}

            <button type="submit" disabled={pending} aria-busy={pending || undefined} className="btn btn-primary w-full">
              {pending ? <Spinner className="mr-2" /> : null}
              {pending ? "Entrando..." : "Entrar"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-muted">
            Ainda não tem conta?{" "}
            <Link href="/cadastro" className="link font-medium">
              Criar conta
            </Link>
          </p>

          <div className="mt-4 rounded-xl border border-dashed border-line-strong bg-surface-2 px-4 py-3 text-center text-xs text-muted">
            Ambiente de demonstração · <span className="font-medium text-ink">dono@demo.test</span> / demo1234
          </div>
        </div>
      </div>
    </main>
  );
}
