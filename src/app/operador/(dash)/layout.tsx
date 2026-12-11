import Link from "next/link";
import { requireOperator } from "@/lib/platform/auth";
import { operatorLogoutAction } from "@/lib/platform/actions";
import { OPERATOR_ROLE_LABEL, canOp } from "@/lib/platform/rbac";

export default async function OperatorLayout({ children }: { children: React.ReactNode }) {
  const op = await requireOperator();
  return (
    <div className="min-h-screen bg-canvas">
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-6">
            <Link href="/operador" className="text-sm font-bold tracking-tight text-ink">Ophex · Operação</Link>
            <nav className="flex items-center gap-4 text-sm">
              <Link href="/operador" className="font-medium text-muted hover:text-brand">Inquilinos</Link>
              {canOp(op.role, "support.access") && <Link href="/operador/suporte" className="font-medium text-muted hover:text-brand">Suporte</Link>}
              {canOp(op.role, "tenants.plan") && <Link href="/operador/planos" className="font-medium text-muted hover:text-brand">Planos</Link>}
              {canOp(op.role, "billing.manage") && <Link href="/operador/faturamento" className="font-medium text-muted hover:text-brand">Faturamento</Link>}
              {canOp(op.role, "billing.manage") && <Link href="/operador/custos" className="font-medium text-muted hover:text-brand">Custos</Link>}
              {canOp(op.role, "platform.rollout") && <Link href="/operador/lancamentos" className="font-medium text-muted hover:text-brand">Lançamentos</Link>}
              {canOp(op.role, "platform.ops") && <Link href="/operador/saude" className="font-medium text-muted hover:text-brand">Saúde</Link>}
            </nav>
          </div>
          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-xs font-medium text-ink">{op.name}</div>
              <div className="text-[11px] text-faint">{OPERATOR_ROLE_LABEL[op.role]}</div>
            </div>
            <form action={operatorLogoutAction}>
              <button type="submit" className="btn btn-xs btn-ghost">Sair</button>
            </form>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">{children}</main>
    </div>
  );
}
