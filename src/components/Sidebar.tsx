"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  IconGrid,
  IconCalendar,
  IconUsers,
  IconFunnel,
  IconMessage,
  IconWallet,
  IconBolt,
  IconSparkles,
  IconLogout,
  IconActivity,
} from "@/components/icons";

type NavItem = { href: string; label: string; Icon: (p: { className?: string }) => React.ReactNode };

const MAIN: NavItem[] = [
  { href: "/dashboard", label: "Painel", Icon: IconGrid },
  { href: "/agenda", label: "Agenda", Icon: IconCalendar },
  { href: "/pacientes", label: "Pacientes", Icon: IconUsers },
  { href: "/funil", label: "Funil", Icon: IconFunnel },
];
const GROWTH: NavItem[] = [
  { href: "/mensagens", label: "Mensagens", Icon: IconMessage },
  { href: "/financeiro", label: "Financeiro", Icon: IconWallet },
  { href: "/automacoes", label: "Automações", Icon: IconBolt },
  { href: "/ia", label: "Inteligência", Icon: IconSparkles },
];

const roleLabel: Record<string, string> = {
  owner: "Dono",
  admin: "Administrador",
  doctor: "Médico",
  secretary: "Secretária",
};

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export default function Sidebar({
  user,
  logoutAction,
}: {
  user: { name: string; role: string; companyName: string };
  logoutAction: () => void;
}) {
  const pathname = usePathname();
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");

  return (
    <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-line bg-surface">
      {/* Brand */}
      <div className="flex items-center gap-2.5 px-5 pb-4 pt-5">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand text-white shadow-[var(--shadow-card)]">
          <IconActivity className="h-5 w-5" />
        </span>
        <div className="leading-tight">
          <div className="font-display text-[17px] font-extrabold tracking-tight text-ink">MedFlow</div>
          <div className="truncate text-[11px] font-medium text-faint">{user.companyName}</div>
        </div>
      </div>

      <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-2">
        <Group items={MAIN} isActive={isActive} />
        <div>
          <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-faint">
            Crescimento
          </div>
          <Group items={GROWTH} isActive={isActive} />
        </div>
      </nav>

      {/* User */}
      <div className="border-t border-line p-3">
        <div className="flex items-center gap-3 px-2 py-1.5">
          <span className="avatar">{initials(user.name)}</span>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-sm font-semibold text-ink">{user.name}</div>
            <div className="text-[11px] text-faint">{roleLabel[user.role] ?? user.role}</div>
          </div>
        </div>
        <form action={logoutAction} className="mt-1">
          <button
            type="submit"
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-muted hover:bg-danger-50 hover:text-danger"
          >
            <IconLogout className="h-[18px] w-[18px]" /> Sair
          </button>
        </form>
      </div>
    </aside>
  );
}

function Group({ items, isActive }: { items: NavItem[]; isActive: (h: string) => boolean }) {
  return (
    <div className="space-y-0.5">
      {items.map(({ href, label, Icon }) => {
        const active = isActive(href);
        return (
          <Link
            key={href}
            href={href}
            className={`group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all ${
              active
                ? "bg-brand text-white shadow-[var(--shadow-card)]"
                : "text-muted hover:bg-brand-50 hover:text-brand"
            }`}
          >
            <Icon className={`h-[18px] w-[18px] ${active ? "text-white" : "text-faint group-hover:text-brand"}`} />
            {label}
          </Link>
        );
      })}
    </div>
  );
}
