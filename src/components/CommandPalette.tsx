"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { searchContacts } from "@/lib/actions/patients";
import { IconSearch, IconUsers, IconArrowRight, IconPlus, IconClock } from "@/components/icons";
import { Spinner } from "@/components/ui/SubmitButton";
import { useFocusTrap } from "@/components/ui/useFocusTrap";
import { CmdKHint } from "@/components/ui/CmdKHint";
import { useDelayedUnmount } from "@/components/ui/useDelayedUnmount";
import { RECENT_PATIENTS_KEY } from "@/components/pacientes/RecentPatientTracker";
import { visibleReports } from "@/lib/reports";
import { canBuild } from "@/lib/report-builder";

// Paleta de comandos (⌘K / Ctrl+K): de qualquer tela, o usuário salta para uma
// página permitida ou acha um paciente por nome/telefone sem navegar até a lista.
// Feita à mão (sem lib). A navegação por página é filtrada por capability/papel
// no cliente (apenas atalho — cada página reforça requireCap no servidor); a
// busca de pacientes é escopada ao tenant no servidor (searchContacts).
export const PALETTE_OPEN_EVENT = "ophex:palette:open";

// `show`: quando presente, decide SOZINHO a visibilidade (ignora cap/roles), para
// destinos sem uma única capability fixa — tem que casar com o gate real da página
// (mesmo contrato do Sidebar), senão a paleta reintroduz shown-but-403 /
// reachable-but-hidden que a barra lateral já fecha.
type Page = { href: string; label: string; cap: string; roles?: string[]; show?: (caps: string[], role: string) => boolean };

// Mesmas rotas/caps da barra lateral (dados puros, sem ícones).
const PAGES: Page[] = [
  { href: "/dashboard", label: "Painel", cap: "dashboard.view" },
  { href: "/agenda", label: "Agenda", cap: "agenda.view" },
  { href: "/pacientes", label: "Pacientes", cap: "patients.view" },
  { href: "/alertas", label: "Alertas clínicos", cap: "patients.view", roles: ["doctor", "admin", "owner"] },
  { href: "/funil", label: "Funil", cap: "crm.view" },
  { href: "/tarefas", label: "Tarefas", cap: "tasks.view" },
  { href: "/copiloto", label: "Copiloto", cap: "patients.view" },
  { href: "/mensagens", label: "Mensagens", cap: "inbox.view" },
  { href: "/financeiro", label: "Financeiro", cap: "finance.view" },
  { href: "/financeiro/contas", label: "Contas e conciliação", cap: "finance.books" },
  { href: "/financeiro/guias", label: "Guias de convênio", cap: "finance.view" },
  { href: "/financeiro/lotes", label: "Lotes de convênio", cap: "finance.view" },
  { href: "/automacoes", label: "Automações", cap: "automations.view" },
  { href: "/campanhas", label: "Campanhas", cap: "automations.view" },
  { href: "/ia", label: "Inteligência", cap: "ai.view" },
  { href: "/relatorios", label: "Relatórios", cap: "dashboard.view", show: (caps, role) => visibleReports(caps, role).length > 0 },
  { href: "/configuracoes/estoque", label: "Estoque", cap: "finance.books" },
  { href: "/configuracoes", label: "Administração", cap: "settings.view" },
  { href: "/configuracoes/assinatura", label: "Assinatura Ophex", cap: "billing.manage" },
  { href: "/conta", label: "Minha conta", cap: "dashboard.view" },
];

// Ações de criação rápida (mesmas capacidades das páginas). As telas com
// formulário embutido (pacientes/agenda/financeiro/tarefas) recebem âncora
// #novo para rolar até o formulário; as demais são rotas de criação próprias.
const ACTIONS: Page[] = [
  { href: "/pacientes#novo", label: "Novo paciente", cap: "patients.view" },
  { href: "/agenda#novo", label: "Nova consulta", cap: "agenda.view" },
  { href: "/financeiro#novo", label: "Nova cobrança", cap: "finance.view" },
  { href: "/tarefas#novo", label: "Nova tarefa", cap: "tasks.view" },
  { href: "/mensagens/novo", label: "Novo lead", cap: "inbox.view" },
  { href: "/campanhas/nova", label: "Nova campanha", cap: "automations.view" },
  // O construtor de relatórios exige canBuild (owner/admin/manager), não só
  // dashboard.view — senão médico/secretária (que têm dashboard.view) veriam a ação
  // e tomariam 403. Gate pela MESMA regra da página (/relatorios/novo).
  { href: "/relatorios/novo", label: "Novo relatório", cap: "dashboard.view", show: (_caps, role) => canBuild(role) },
];

type Contact = { id: string; name: string; phone: string | null; stage: string };
type Recent = { id: string; name: string };
type Result =
  | { kind: "recent"; href: string; label: string }
  | { kind: "page"; href: string; label: string }
  | { kind: "action"; href: string; label: string }
  | { kind: "contact"; href: string; label: string; sub: string | null };

const GROUP_LABEL: Record<Result["kind"], string> = {
  recent: "Recentes",
  page: "Ir para",
  action: "Ações",
  contact: "Pacientes",
};

export default function CommandPalette({ allowedCaps, role }: { allowedCaps: string[]; role: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [recents, setRecents] = useState<Recent[]>([]);
  const [active, setActive] = useState(0);
  const { mounted, leaving } = useDelayedUnmount(open);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  // Sequência de busca: o debounce reduz, mas não elimina, pedidos sobrepostos
  // (uma pausa e seguir digitando enquanto um pedido lento está em voo). Sem isto,
  // o resultado de um termo anterior pode resolver por último e cair sob o termo
  // atual. Só aplicamos a resposta do último pedido disparado.
  const reqSeq = useRef(0);
  // Options are driven by arrow keys + aria-activedescendant (tabindex=-1), so
  // the trap keeps Tab on the search input and never leaks to the page behind.
  useFocusTrap(open, panelRef);

  const term = q.trim().toLowerCase();

  const pages = useMemo(
    () => PAGES.filter((p) => (p.show ? p.show(allowedCaps, role) : allowedCaps.includes(p.cap) && (!p.roles || p.roles.includes(role)))),
    [allowedCaps, role],
  );
  const navMatches = useMemo(
    () => (term ? pages.filter((p) => p.label.toLowerCase().includes(term)) : pages),
    [pages, term],
  );
  const actions = useMemo(
    () => ACTIONS.filter((a) => (a.show ? a.show(allowedCaps, role) : allowedCaps.includes(a.cap) && (!a.roles || a.roles.includes(role)))),
    [allowedCaps, role],
  );
  const actionMatches = useMemo(
    () => (term ? actions.filter((a) => a.label.toLowerCase().includes(term)) : actions),
    [actions, term],
  );

  // Abre com ⌘K/Ctrl+K em qualquer lugar; também por evento (botão na barra).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener(PALETTE_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener(PALETTE_OPEN_EVENT, onOpen);
    };
  }, []);

  // Ao abrir: limpa, guarda o foco e foca a busca. Ao fechar: devolve o foco.
  useEffect(() => {
    if (open) {
      restoreFocus.current = (document.activeElement as HTMLElement) ?? null;
      setQ("");
      setContacts([]);
      setActive(0);
      try {
        const raw = localStorage.getItem(RECENT_PATIENTS_KEY);
        const list: Recent[] = raw ? JSON.parse(raw) : [];
        setRecents(Array.isArray(list) ? list.filter((r) => r && r.id && r.name).slice(0, 6) : []);
      } catch {
        setRecents([]);
      }
      const t = setTimeout(() => inputRef.current?.focus(), 0);
      return () => clearTimeout(t);
    }
    restoreFocus.current?.focus?.();
  }, [open]);

  // Busca de pacientes (debounced) enquanto digita.
  useEffect(() => {
    if (!open) return;
    if (term.length < 2) {
      setContacts([]);
      return;
    }
    const handle = setTimeout(() => {
      const seq = ++reqSeq.current;
      startTransition(async () => {
        try {
          const res = await searchContacts(term);
          if (reqSeq.current === seq) setContacts(res);
        } catch {
          if (reqSeq.current === seq) setContacts([]);
        }
      });
    }, 180);
    return () => clearTimeout(handle);
  }, [term, open]);

  const results = useMemo<Result[]>(
    () => [
      // "Recentes" só aparece com a busca vazia (atalho para reabrir pacientes).
      ...(term ? [] : recents.map((r) => ({ kind: "recent" as const, href: `/pacientes/${r.id}`, label: r.name }))),
      ...navMatches.map((p) => ({ kind: "page" as const, href: p.href, label: p.label })),
      ...actionMatches.map((a) => ({ kind: "action" as const, href: a.href, label: a.label })),
      ...contacts.map((c) => ({ kind: "contact" as const, href: `/pacientes/${c.id}`, label: c.name, sub: c.phone })),
    ],
    [term, recents, navMatches, actionMatches, contacts],
  );

  useEffect(() => {
    setActive(0);
  }, [term]);

  // A lista rola (max-h-[50vh]); ao navegar com as setas, mantém a opção ativa
  // visível. Sem isto, descer além da dobra escondia o item destacado e a
  // navegação por teclado "sumia". block:"nearest" não rola à toa e é instantâneo
  // (sem behavior:smooth → respeita reduced-motion).
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`#cmdk-opt-${active}`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active, open, results.length]);

  const go = useCallback(
    (href: string) => {
      setOpen(false);
      // Aciona a barra de progresso de topo para a navegação programática (router.push
      // não dispara clique em <a>), só quando o destino é diferente do atual — assim o
      // salto pela paleta dá o mesmo feedback de um link.
      try {
        const url = new URL(href, window.location.href);
        if (url.pathname !== window.location.pathname || url.search !== window.location.search) {
          window.dispatchEvent(new Event("ophex:nav-start"));
        }
      } catch {
        /* href relativo inválido: segue sem barra */
      }
      router.push(href);
    },
    [router],
  );

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => (results.length ? Math.min(a + 1, results.length - 1) : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const r = results[active];
      if (r) go(r.href);
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
    }
  }

  if ((!open && !mounted) || typeof document === "undefined") return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[90] flex items-start justify-center bg-black/40 p-4 pt-[12vh] ${
        leaving ? "anim-backdrop-out pointer-events-none" : "anim-backdrop"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !leaving) setOpen(false);
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Busca e comandos"
        aria-hidden={leaving || undefined}
        className={`w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-surface shadow-xl ${
          leaving ? "anim-dialog-out" : "anim-dialog"
        }`}
      >
        <div className="flex items-center gap-2 border-b border-line px-4">
          <IconSearch className="h-4 w-4 shrink-0 text-faint" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKeyDown}
            role="combobox"
            aria-expanded="true"
            aria-controls="cmdk-list"
            aria-activedescendant={results[active] ? `cmdk-opt-${active}` : undefined}
            placeholder="Buscar paciente, página ou ação…"
            className="w-full bg-transparent py-3.5 text-sm text-ink outline-none placeholder:text-faint"
            data-command-input
            autoComplete="off"
            spellCheck={false}
          />
          {pending ? <Spinner className="shrink-0 text-faint" /> : null}
        </div>

        <ul ref={listRef} id="cmdk-list" role="listbox" className="max-h-[50vh] overflow-y-auto py-1" data-command-list>
          {results.length === 0 ? (
            <li className="px-4 py-6 text-center text-sm text-faint">
              {term.length >= 2 ? "Nada encontrado." : "Digite para buscar um paciente ou página."}
            </li>
          ) : (
            results.map((r, i) => {
              const newGroup = i === 0 || results[i - 1].kind !== r.kind;
              const icon =
                r.kind === "recent" ? <IconClock className="h-4 w-4" />
                : r.kind === "contact" ? <IconUsers className="h-4 w-4" />
                : r.kind === "action" ? <IconPlus className="h-4 w-4" />
                : <IconArrowRight className="h-4 w-4" />;
              return (
                <li key={`${r.kind}-${r.href}-${i}`} role="presentation">
                  {newGroup ? (
                    <div className="px-4 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-faint">{GROUP_LABEL[r.kind]}</div>
                  ) : null}
                  <button
                    type="button"
                    id={`cmdk-opt-${i}`}
                    role="option"
                    tabIndex={-1}
                    aria-selected={i === active}
                    onMouseEnter={() => setActive(i)}
                    onClick={() => go(r.href)}
                    className={`flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm ${
                      i === active ? "bg-brand-50 text-brand" : "text-ink"
                    }`}
                    data-command-option
                    data-command-kind={r.kind}
                  >
                    <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ${i === active ? "bg-brand text-white" : "bg-surface-2 text-faint"}`}>
                      {icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{r.label}</span>
                      {r.kind === "contact" && r.sub ? <span className="block truncate text-xs text-muted">{r.sub}</span> : null}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <div className="flex items-center justify-between border-t border-line px-4 py-2 text-[11px] text-faint">
          <span>↑↓ navegar · Enter abrir · Esc fechar</span>
          <CmdKHint />
        </div>
      </div>
    </div>,
    document.body,
  );
}
