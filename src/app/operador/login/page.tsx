import { redirect } from "next/navigation";
import { getCurrentOperator } from "@/lib/platform/auth";
import { operatorLoginAction } from "@/lib/platform/actions";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { PasswordInput } from "@/components/ui/PasswordInput";

export const metadata = { title: "Ophex — Operação" };

export default async function OperatorLoginPage({ searchParams }: { searchParams: Promise<{ err?: string }> }) {
  const op = await getCurrentOperator();
  if (op) redirect("/operador");
  const { err } = await searchParams;

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas px-4">
      <div className="stagger w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="text-lg font-bold tracking-tight text-ink">Ophex · Operação</div>
          <p className="mt-1 text-xs text-muted">Área restrita da plataforma. Separada do aplicativo das clínicas.</p>
        </div>
        <form action={operatorLoginAction} className="card card-pad space-y-3" data-op-login>
          {err && <div className="anim-field rounded-lg border border-danger/30 bg-danger-50 p-2.5 text-sm text-danger">{err === "rate" ? "Muitas tentativas. Aguarde alguns minutos e tente de novo." : "Credenciais inválidas."}</div>}
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-faint">E-mail do operador</span>
            <input id="email" name="email" type="email" autoComplete="username" autoFocus required className="input w-full" />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-faint">Senha</span>
            <PasswordInput id="password" name="password" autoComplete="current-password" required className="input w-full" />
          </label>
          <SubmitButton className="btn btn-primary w-full" pendingLabel="Entrando...">Entrar</SubmitButton>
          <p className="text-center text-[11px] text-faint">A verificação em duas etapas será exigida nesta área.</p>
        </form>
      </div>
    </div>
  );
}
