import Link from "next/link";
import { requireOperator } from "@/lib/platform/auth";
import { operatorLogoutAction } from "@/lib/platform/actions";
import { OPERATOR_ROLE_LABEL, canOp } from "@/lib/platform/rbac";
import OperatorNav from "@/components/operador/OperatorNav";

export default async function OperatorLayout({ children }: { children: React.ReactNode }) {
  const op = await requireOperator();
  const navItems = [
    { href: "/operador", label: "Inquilinos" },
    ...(canOp(op.role, "support.access") ? [{ href: "/operador/suporte", label: "Suporte" }] : []),
    ...(canOp(op.role, "tenants.plan") ? [{ href: "/operador/planos", label: "Planos" }] : []),
    ...(canOp(op.role, "billing.manage") ? [{ href: "/operador/faturamento", label: "Faturamento" }] : []),
    ...(canOp(op.role, "billing.manage") ? [{ href: "/operador/custos", label: "Custos" }] : []),
    ...(canOp(op.role, "platform.rollout") ? [{ href: "/operador/lancamentos", label: "Lançamentos" }] : []),
    ...(canOp(op.role, "platform.ops") ? [{ href: "/operador/saude", label: "Saúde" }] : []),
  ];
  return (
    <div className="min-h-screen bg-canvas">
      <a href="#conteudo" className="skip-link">Pular para o conteúdo</a>
      <header className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-6">
            <Link href="/operador" className="text-sm font-bold tracking-tight text-ink">Ophex · Operação</Link>
            <OperatorNav items={navItems} />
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
      <main id="conteudo" tabIndex={-1} className="mx-auto w-full max-w-6xl px-4 py-6 outline-none sm:px-6">{children}</main>
    </div>
  );
}
