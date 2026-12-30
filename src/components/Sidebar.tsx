"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import NavPending from "@/components/NavPending";
import HelpDrawer from "@/components/HelpDrawer";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { CmdKHint } from "@/components/ui/CmdKHint";
import { useFocusTrap } from "@/components/ui/useFocusTrap";
import { useDelayedUnmount } from "@/components/ui/useDelayedUnmount";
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
  IconHelp,
  IconSearch,
} from "@/components/icons";
import { PALETTE_OPEN_EVENT } from "@/components/CommandPalette";
import { visibleReports } from "@/lib/reports";

function openPalette() {
  window.dispatchEvent(new Event(PALETTE_OPEN_EVENT));
}

type NavItem = {
  href: string;
  label: string;
  cap: string;
  // Opcional: além da capability, restringe a certos papéis (ex.: alertas
  // clínicos só para o time clínico).
  roles?: string[];
  // Opcional: predicado que define SOZINHO a visibilidade do item (ignora `cap`/
  // `roles`), para quando o destino não tem uma única capability fixa. Precisa
  // casar exatamente com o gate real da página (ex.: Relatórios aparece se o
  // usuário tem ao menos um relatório visível — a MESMA regra que a página usa —
  // senão um papel com finance.view mas sem dashboard.view teria a página de
  // relatórios utilizável e nenhum link para ela: reachable-but-hidden).
  show?: (caps: string[], role: string) => boolean;
  Icon: (p: { className?: string }) => React.ReactNode;
  // Cor própria do ícone (estado inativo). No item ativo o ícone fica branco
  // sobre o fundo da marca, por legibilidade. Hex literal para o JIT do Tailwind.
  color: string;
};

const MAIN: NavItem[] = [
  { href: "/dashboard", label: "Painel", cap: "dashboard.view", Icon: IconGrid, color: "text-[#4f46e5]" },
  { href: "/agenda", label: "Agenda", cap: "agenda.view", Icon: IconCalendar, color: "text-[#2563eb]" },
  { href: "/pacientes", label: "Pacientes", cap: "patients.view", Icon: IconUsers, color: "text-[#0891b2]" },
  { href: "/alertas", label: "Alertas clínicos", cap: "patients.view", roles: ["doctor", "admin", "owner"], Icon: IconActivity, color: "text-[#dc2626]" },
  { href: "/funil", label: "Funil", cap: "crm.view", Icon: IconFunnel, color: "text-[#c026d3]" },
  { href: "/tarefas", label: "Tarefas", cap: "tasks.view", Icon: IconCheck, color: "text-[#059669]" },
  { href: "/copiloto", label: "Copiloto", cap: "patients.view", Icon: IconSparkles, color: "text-[#9333ea]" },
];
const GROWTH: NavItem[] = [
  { href: "/mensagens", label: "Mensagens", cap: "inbox.view", Icon: IconMessage, color: "text-[#0284c7]" },
  { href: "/financeiro", label: "Financeiro", cap: "finance.view", Icon: IconWallet, color: "text-[#15935f]" },
  { href: "/financeiro/contas", label: "Contas e conciliação", cap: "finance.books", Icon: IconWallet, color: "text-[#0d9488]" },
  { href: "/financeiro/guias", label: "Guias de convênio", cap: "finance.view", Icon: IconWallet, color: "text-[#0e7490]" },
  { href: "/financeiro/lotes", label: "Lotes de convênio", cap: "finance.view", Icon: IconWallet, color: "text-[#0369a1]" },
  { href: "/automacoes", label: "Automações", cap: "automations.view", Icon: IconBolt, color: "text-[#d97706]" },
  { href: "/campanhas", label: "Campanhas", cap: "automations.view", Icon: IconMessage, color: "text-[#db2777]" },
  { href: "/ia", label: "Inteligência", cap: "ai.view", Icon: IconSparkles, color: "text-[#7c3aed]" },
  // Relatórios: a página só faz requireUser e mostra os relatórios que as caps do
  // usuário liberam (visibleReports), nunca 403. Gatear o link por dashboard.view
  // escondia a página de quem tem outra cap de relatório (finance/crm/agenda/ia/
  // patients/tasks) mas não dashboard.view. Usa a MESMA fonte da verdade da página.
  { href: "/relatorios", label: "Relatórios", cap: "dashboard.view", show: (caps, role) => visibleReports(caps, role).length > 0, Icon: IconChart, color: "text-[#4338ca]" },
  // Estoque é gerido por dono/admin/gerente. O gerente não tem settings.view,
  // por isso o item vive aqui (não em Administração). A VISIBILIDADE precisa casar
  // exatamente com o gate do destino: a página e todas as ações de estoque exigem
  // finance.books (STOCK_CAP, que mapeia exatamente dono/admin/gerente por padrão).
  // Antes o item era gated por tasks.view + lista de papéis — um proxy que divergia
  // do finance.books real: um papel personalizado com tasks.view mas SEM finance.books
  // via o item e levava 403 (shown-but-403); e um papel com finance.books fora da
  // lista podia usar a página sem nunca ver o link (reachable-but-hidden). Gate pela
  // própria cap do destino (mesmo padrão dos demais itens) fecha as duas pontas.
  { href: "/configuracoes/estoque", label: "Estoque", cap: "finance.books", Icon: IconGrid, color: "text-[#ea580c]" },
];
const ADMIN: NavItem[] = [
  { href: "/configuracoes", label: "Administração", cap: "settings.view", Icon: IconShield, color: "text-[#475569]" },
  { href: "/configuracoes/assinatura", label: "Assinatura Ophex", cap: "billing.manage", Icon: IconWallet, color: "text-[#b7791f]" },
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
  // Marca como ativo apenas o item MAIS específico que casa com a rota atual.
  // Sem isto, um item pai (ex.: /financeiro) e um filho que também é item de menu
  // (ex.: /financeiro/guias) acendem juntos quando a rota é a do filho.
  const navHrefs = [...MAIN, ...GROWTH, ...ADMIN].map((i) => i.href).concat(["/notificacoes", "/conta"]);
  let activeHref = "";
  let bestLen = -1;
  for (const h of navHrefs) {
    if ((pathname === h || pathname.startsWith(h + "/")) && h.length > bestLen) {
      activeHref = h;
      bestLen = h.length;
    }
  }
  const isActive = (href: string) => bestLen >= 0 && href === activeHref;
  const [open, setOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  // Mantém o fundo escuro montado enquanto o drawer desliza para fora (300ms),
  // em vez de o fundo sumir na hora e o drawer continuar deslizando sozinho.
  const { mounted: backdropMounted, leaving: backdropLeaving } = useDelayedUnmount(open, 300);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  // Trap focus inside the drawer while it is the mobile overlay (open is only
  // ever true below lg). On desktop the sidebar is a static column, no trap.
  useFocusTrap(open, drawerRef);

  // Only show modules this role may reach (RBAC). A group with no visible item
  // is dropped entirely, including its heading.
  const caps = new Set(allowedCaps);
  const okRole = (i: NavItem) => !i.roles || i.roles.includes(user.role);
  // Visibilidade de um item: se tem `show`, ele decide SOZINHO (destino sem uma
  // única cap fixa); senão, a cap + o gate por papel. Mantém visibilidade == gate
  // real do destino nos dois sentidos (sem shown-but-403 e sem reachable-but-hidden).
  const canSee = (i: NavItem) => (i.show ? i.show(allowedCaps, user.role) : caps.has(i.cap) && okRole(i));
  const mainItems = MAIN.filter(canSee);
  const growthItems = GROWTH.filter(canSee);
  // okRole aqui também (consistente com MAIN/GROWTH): hoje nenhum item de ADMIN usa
  // `roles`, mas sem isto um futuro item admin com gate por papel seria mostrado a
  // quem o destino recusaria (órfão-403). Custa nada e fecha o furo de antemão.
  const adminItems = ADMIN.filter(canSee);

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

  // Teclado/foco do menu mobile (§143), mesma convenção dos outros overlays:
  // Esc fecha; ao abrir, foca o botão de fechar; ao fechar, devolve o foco ao
  // botão que abriu. Só roda no mobile (no desktop `open` nunca fica true).
  useEffect(() => {
    if (!open) return;
    closeBtnRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      menuBtnRef.current?.focus();
    };
  }, [open]);

  return (
    <>
      {/* Mobile top bar */}
      <header data-app-chrome className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface/95 px-4 py-2.5 backdrop-blur lg:hidden">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand text-white shadow-[var(--shadow-card)]">
            <IconActivity className="h-[18px] w-[18px]" />
          </span>
          <span className="font-display text-[16px] font-extrabold tracking-tight text-ink">Ophex</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={openPalette}
            aria-label="Busca rápida"
            aria-haspopup="dialog"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-line text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
            data-command-trigger
          >
            <IconSearch className="h-5 w-5" />
          </button>
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            aria-label="Ajuda / Como fazer"
            aria-haspopup="dialog"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-line text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
          >
            <IconHelp className="h-5 w-5" />
          </button>
          <Link
            href="/notificacoes"
            aria-label={unreadNotifications > 0 ? `Avisos (${unreadNotifications} não lidos)` : "Avisos"}
            className="relative flex h-10 w-10 items-center justify-center rounded-xl border border-line text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
          >
            <IconBell className="h-5 w-5" />
            {unreadNotifications > 0 ? (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold text-white">
                {unreadNotifications > 9 ? "9+" : unreadNotifications}
              </span>
            ) : null}
          </Link>
          <button
            ref={menuBtnRef}
            type="button"
            onClick={() => setOpen(true)}
            aria-label="Abrir menu"
            aria-expanded={open}
            aria-controls="app-nav-drawer"
            className="flex h-10 w-10 items-center justify-center rounded-xl border border-line text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
          >
            <IconMenu className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Backdrop (mobile only) — fica durante o slide-out do drawer */}
      {backdropMounted ? (
        <button
          type="button"
          aria-label="Fechar menu"
          aria-hidden={backdropLeaving || undefined}
          onClick={() => setOpen(false)}
          className={`fixed inset-0 z-40 bg-ink/40 backdrop-blur-[2px] lg:hidden ${
            backdropLeaving ? "anim-backdrop-out pointer-events-none" : "anim-backdrop"
          }`}
        />
      ) : null}

      <aside
        ref={drawerRef}
        id="app-nav-drawer"
        data-app-chrome
        // Mesmo elemento serve o drawer modal do mobile E a coluna fixa do desktop.
        // `open` só é true no mobile, então só aí vira dialog/modal: sem aria-modal
        // a armadilha de foco só prende o Tab — um leitor de tela (cursor virtual do
        // VoiceOver/TalkBack) ainda vaza para o conteúdo atrás do backdrop (§143).
        // No desktop fica sem esses atributos (é uma <aside> complementar normal).
        role={open ? "dialog" : undefined}
        aria-modal={open ? true : undefined}
        aria-label={open ? "Menu de navegação" : undefined}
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
              <div className="font-display text-[17px] font-extrabold tracking-tight text-ink">Ophex</div>
              <div className="truncate text-[11px] font-medium text-faint">{user.companyName}</div>
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={() => setOpen(false)}
            aria-label="Fechar menu"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand lg:hidden"
          >
            <IconX className="h-5 w-5" />
          </button>
        </div>

        {/* Busca / comandos (⌘K) */}
        <div className="px-3 pb-2">
          <button
            type="button"
            onClick={openPalette}
            aria-haspopup="dialog"
            className="flex w-full items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2 text-left text-sm text-faint transition-colors hover:border-line-strong hover:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
            data-command-trigger
          >
            <IconSearch className="h-4 w-4 shrink-0" />
            <span className="flex-1">Busca rápida</span>
            <CmdKHint className="rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] font-medium text-faint" />
          </button>
        </div>

        <nav aria-label="Navegação principal" className="flex-1 space-y-6 overflow-y-auto px-3 py-2">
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
          <nav aria-label="Conta e sessão">
            <Link
              href="/notificacoes"
              aria-current={isActive("/notificacoes") ? "page" : undefined}
              className={`mt-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                isActive("/notificacoes") ? "bg-brand text-white shadow-[var(--shadow-card)]" : "text-muted hover:bg-brand-50 hover:text-brand"
              }`}
            >
              <IconBell className={`h-[18px] w-[18px] ${isActive("/notificacoes") ? "text-white" : "text-[#d97706]"}`} /> Avisos
              {unreadNotifications > 0 ? (
                <span className="ml-auto flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1.5 text-[11px] font-semibold text-white">
                  {unreadNotifications > 9 ? "9+" : unreadNotifications}
                </span>
              ) : null}
            </Link>
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              aria-haspopup="dialog"
              className="mt-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-muted transition-all hover:bg-brand-50 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              <IconHelp className="h-[18px] w-[18px] text-[#0284c7]" /> Ajuda / Como fazer
            </button>
            <Link
              href="/conta"
              aria-current={isActive("/conta") ? "page" : undefined}
              className={`mt-1 flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                isActive("/conta") ? "bg-brand text-white shadow-[var(--shadow-card)]" : "text-muted hover:bg-brand-50 hover:text-brand"
              }`}
            >
              <IconLock className={`h-[18px] w-[18px] ${isActive("/conta") ? "text-white" : "text-[#475569]"}`} /> Minha conta
            </Link>
            <form action={logoutAction} className="mt-1">
              <SubmitButton
                className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium text-muted transition-all hover:bg-danger-50 hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
                pendingLabel="Saindo..."
              >
                <IconLogout className="h-[18px] w-[18px] text-[#c23b3b]" /> Sair
              </SubmitButton>
            </form>
          </nav>
        </div>
      </aside>

      <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} pathname={pathname} />
    </>
  );
}

function Group({ items, isActive }: { items: NavItem[]; isActive: (h: string) => boolean }) {
  return (
    <div className="space-y-0.5">
      {items.map(({ href, label, Icon, color }) => {
        const active = isActive(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`group relative flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
              active
                ? "bg-brand text-white shadow-[var(--shadow-card)]"
                : "text-muted hover:bg-brand-50 hover:text-brand"
            }`}
          >
            <Icon className={`h-[18px] w-[18px] ${active ? "text-white" : color}`} />
            {label}
            <NavPending />
          </Link>
        );
      })}
    </div>
  );
}
