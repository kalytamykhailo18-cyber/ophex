"use client";

import { useEffect, useState } from "react";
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
  IconChart,
  IconLogout,
  IconActivity,
  IconCheck,
  IconShield,
  IconLock,
  IconMenu,
  IconX,
  IconBell,
} from "@/components/icons";

type NavItem = {
  href: string;
  label: string;
  cap: string;
  // Opcional: além da capability, restringe a certos papéis (ex.: alertas
  // clínicos só para o time clínico).
  roles?: string[];
  Icon: (p: { className?: string }) => React.ReactNode;
};

const MAIN: NavItem[] = [
  { href: "/dashboard", label: "Painel", cap: "dashboard.view", Icon: IconGrid },
  { href: "/agenda", label: "Agenda", cap: "agenda.view", Icon: IconCalendar },
  { href: "/pacientes", label: "Pacientes", cap: "patients.view", Icon: IconUsers },
  { href: "/alertas", label: "Alertas clínicos", cap: "patients.view", roles: ["doctor", "admin", "owner"], Icon: IconActivity },
  { href: "/funil", label: "Funil", cap: "crm.view", Icon: IconFunnel },
  { href: "/tarefas", label: "Tarefas", cap: "tasks.view", Icon: IconCheck },
  { href: "/copiloto", label: "Copiloto", cap: "patients.view", Icon: IconSparkles },
];
const GROWTH: NavItem[] = [
  { href: "/mensagens", label: "Mensagens", cap: "inbox.view", Icon: IconMessage },
  { href: "/financeiro", label: "Financeiro", cap: "finance.view", Icon: IconWallet },
  { href: "/financeiro/contas", label: "Contas e conciliação", cap: "finance.books", Icon: IconWallet },
  { href: "/financeiro/guias", label: "Guias de convênio", cap: "finance.view", Icon: IconWallet },
  { href: "/financeiro/lotes", label: "Lotes de convênio", cap: "finance.view", Icon: IconWallet },
  { href: "/automacoes", label: "Automações", cap: "automations.view", Icon: IconBolt },
  { href: "/campanhas", label: "Campanhas", cap: "automations.view", Icon: IconMessage },
  { href: "/ia", label: "Inteligência", cap: "ai.view", Icon: IconSparkles },
  { href: "/relatorios", label: "Relatórios", cap: "dashboard.view", Icon: IconChart },
  // Estoque é gerido por dono/admin/gerente. O gerente não tem settings.view,
  // por isso o item vive aqui (não em Administração) com um gate por papel.
  { href: "/configuracoes/estoque", label: "Estoque", cap: "tasks.view", roles: ["owner", "admin", "manager"], Icon: IconGrid },
];
const ADMIN: NavItem[] = [
  { href: "/configuracoes", label: "Administração", cap: "settings.view", Icon: IconShield },
  { href: "/configuracoes/assinatura", label: "Assinatura Ophex", cap: "billing.manage", Icon: IconWallet },
];

const roleLabel: Record<string, string> = {
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  doctor: "Médico",
  secretary: "Secretária",
};

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export default function Sidebar({
  user,
  allowedCaps,
  unreadNotifications = 0,
  logoutAction,
}: {
  user: { name: string; role: string; roleName?: string | null; companyName: string };
  allowedCaps: string[];
  unreadNotifications?: number;
  logoutAction: () => void;
}) {
  const pathname = usePathname();
  const isActive = (href: string) => pathname === href || pathname.startsWith(href + "/");
  const [open, setOpen] = useState(false);

  // Only show modules this role may reach (RBAC). A group with no visible item
  // is dropped entirely, including its heading.
  const caps = new Set(allowedCaps);
  const okRole = (i: NavItem) => !i.roles || i.roles.includes(user.role);
  const mainItems = MAIN.filter((i) => caps.has(i.cap) && okRole(i));
  const growthItems = GROWTH.filter((i) => caps.has(i.cap) && okRole(i));
  const adminItems = ADMIN.filter((i) => caps.has(i.cap));

  // Close the drawer whenever the route changes (a nav link was tapped).
  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  // Lock body scroll while the mobile drawer is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  return (
    <>
      {/* Mobile top bar */}
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface/95 px-4 py-2.5 backdrop-blur lg:hidden">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white shadow-[var(--shadow-card)]">
            <IconActivity className="h-[18px] w-[18px]" />
          </span>
          <span className="font-display text-[16px] font-extrabold tracking-tight text-ink">MedFlow</span>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/notificacoes"
            aria-label={unreadNotifications > 0 ? `Avisos (${unreadNotifications} não lidos)` : "Avisos"}
            className="relative flex h-10 w-10 items-center justify-center rounded-xl border border-line text-muted hover:bg-surface-2"
          >
            <IconBell className="h-5 w-5" />
            {unreadNotifications > 0 ? (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white">
                {unreadNotifications > 9 ? "9+" : unreadNotifications}
              </span>
            ) : null}
          </Link>
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Abrir menu"
            aria-expanded={open}
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-line text-muted hover:bg-surface-2"
          >
            <IconMenu className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Backdrop (mobile only) */}
      {open ? (
        <button
          type="button"
          aria-label="Fechar menu"
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-40 bg-ink/40 backdrop-blur-[2px] lg:hidden"
        />
      ) : null}

      <aside
        className={`fixed inset-y-0 left-0 z-50 flex h-screen w-[17rem] max-w-[85vw] shrink-0 flex-col border-r border-line bg-surface transition-transform duration-300 lg:sticky lg:top-0 lg:z-auto lg:w-64 lg:max-w-none lg:translate-x-0 ${
          open ? "translate-x-0 shadow-2xl" : "-translate-x-full lg:shadow-none"
        }`}
      >
        {/* Brand */}
        <div className="flex items-center justify-between px-5 pb-4 pt-5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand text-white shadow-[var(--shadow-card)]">
              <IconActivity className="h-5 w-5" />
            </span>
            <div className="leading-tight">
              <div className="font-display text-[17px] font-extrabold tracking-tight text-ink">MedFlow</div>
              <div className="truncate text-[11px] font-medium text-faint">{user.companyName}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Fechar menu"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-surface-2 lg:hidden"
          >
            <IconX className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-2">
          {mainItems.length > 0 ? <Group items={mainItems} isActive={isActive} /> : null}
          {growthItems.length > 0 ? (
            <div>
              <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-faint">
                Crescimento
              </div>
              <Group items={growthItems} isActive={isActive} />
            </div>
          ) : null}
          {adminItems.length > 0 ? (
            <div>
              <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-faint">
                Administração
              </div>
              <Group items={adminItems} isActive={isActive} />
            </div>
          ) : null}
        </nav>

        {/* User */}
        <div className="border-t border-line p-3">
          <div className="flex items-center gap-3 px-2 py-1.5">
            <span className="avatar">{initials(user.name)}</span>
            <div className="min-w-0 flex-1 leading-tight">
              <div className="truncate text-sm font-semibold text-ink">{user.name}</div>
              <div className="text-[11px] text-faint">{user.roleName || roleLabel[user.role] || user.role}</div>
            </div>
          </div>
          <Link
            href="/notificacoes"
            className={`mt-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-all ${
              isActive("/notificacoes") ? "bg-brand text-white shadow-[var(--shadow-card)]" : "text-muted hover:bg-brand-50 hover:text-brand"
            }`}
          >
            <IconBell className="h-[18px] w-[18px]" /> Avisos
            {unreadNotifications > 0 ? (
              <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[11px] font-semibold text-white">
                {unreadNotifications > 9 ? "9+" : unreadNotifications}
              </span>
            ) : null}
          </Link>
          <Link
            href="/conta"
            className="mt-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-muted hover:bg-brand-50 hover:text-brand"
          >
            <IconLock className="h-[18px] w-[18px]" /> Minha conta
          </Link>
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
    </>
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
