import Link from "next/link";
import { requireUser } from "@/lib/guard";
import { logoutAction } from "@/lib/actions/auth";

const roleLabel: Record<string, string> = {
  owner: "Dono",
  admin: "Administrador",
  doctor: "Médico",
  secretary: "Secretária",
};

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();

  return (
    <div className="flex min-h-full flex-1">
      <aside className="flex w-60 flex-col border-r border-slate-200 bg-white">
        <div className="px-5 py-5">
          <div className="text-lg font-semibold text-slate-900">MedFlow</div>
          <div className="mt-0.5 text-xs text-slate-500">{user.companyName}</div>
        </div>

        <nav className="flex-1 space-y-1 px-3">
          <NavLink href="/dashboard" label="Painel" />
          <NavLink href="/agenda" label="Agenda" />
          <NavLink href="/pacientes" label="Pacientes" />
          <NavLink href="/funil" label="Funil" />
          <NavLink href="/mensagens" label="Mensagens" />
          <NavLink href="/financeiro" label="Financeiro" />
          <NavLink href="/automacoes" label="Automações" />
          <NavLink href="/ia" label="IA" />
        </nav>

        <div className="border-t border-slate-200 px-5 py-4">
          <div className="text-sm font-medium text-slate-800">{user.name}</div>
          <div className="text-xs text-slate-500">{roleLabel[user.role] ?? user.role}</div>
          <form action={logoutAction} className="mt-3">
            <button
              type="submit"
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Sair
            </button>
          </form>
        </div>
      </aside>

      <main className="flex-1 bg-slate-50 px-8 py-8">{children}</main>
    </div>
  );
}

function NavLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      className="block rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
    >
      {label}
    </Link>
  );
}
