"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconX } from "@/components/icons";
import { useFocusTrap } from "@/components/ui/useFocusTrap";
import { useDelayedUnmount } from "@/components/ui/useDelayedUnmount";
import { TOUR_OPEN_EVENT } from "@/components/Tour";
import { helpAreaForPath, allHelpArticles, HELP_GENERAL, type HelpArticle } from "@/lib/help-content";

// "Ajuda / Como fazer" panel (spec §144). Searchable how-to articles scoped to
// the current area, with a cross-area search and a support line. Static,
// bundled content so it works with zero support and offline. Accessible:
// role=dialog, focus trap, Esc closes, backdrop click closes, focus restored.
export default function HelpDrawer({
  open,
  onClose,
  pathname,
}: {
  open: boolean;
  onClose: () => void;
  pathname: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState("");
  const { mounted, leaving } = useDelayedUnmount(open);

  const area = useMemo(() => helpAreaForPath(pathname), [pathname]);
  const q = query.trim().toLowerCase();

  // Default view: current-area articles + general. Search view: all areas.
  const results = useMemo(() => {
    if (q) {
      return allHelpArticles()
        .filter(({ article }) =>
          article.title.toLowerCase().includes(q) || article.steps.some((s) => s.toLowerCase().includes(q)),
        )
        .map(({ area: label, article }) => ({ label, article }));
    }
    const list: { label: string; article: HelpArticle }[] = [];
    if (area) for (const article of area.articles) list.push({ label: area.label, article });
    for (const article of HELP_GENERAL) list.push({ label: "Geral", article });
    return list;
  }, [q, area]);

  useEffect(() => {
    if (!open) return;
    restoreFocus.current = (document.activeElement as HTMLElement) ?? null;
    const t = setTimeout(() => searchRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      setQuery("");
      restoreFocus.current?.focus?.();
    };
  }, [open]);

  useFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if ((!open && !mounted) || typeof document === "undefined") return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[80] flex justify-end bg-black/40 ${
        leaving ? "anim-backdrop-out pointer-events-none" : "anim-backdrop"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !leaving) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-drawer-title"
        aria-hidden={leaving || undefined}
        data-help-drawer
        className={`flex h-full w-full max-w-md flex-col border-l border-line bg-surface shadow-2xl ${
          leaving ? "anim-drawer-out" : "anim-drawer"
        }`}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <div>
            <h2 id="help-drawer-title" className="text-base font-semibold text-ink">Ajuda / Como fazer</h2>
            <p className="text-[12px] text-faint">{area ? `Dicas para ${area.label}` : "Guias rápidos do sistema"}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar ajuda"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
          >
            <IconX className="h-5 w-5" />
          </button>
        </div>

        <div className="border-b border-line px-5 py-3">
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar ajuda (ex.: agendar, cobrança, senha)"
            aria-label="Buscar na ajuda"
            className="input"
          />
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {results.length === 0 ? (
            <div className="empty">
              <p className="text-sm font-medium text-ink">Nada encontrado para “{query.trim()}”.</p>
              <p className="mt-1 text-[13px] text-muted">Tente outra palavra, ou limpe a busca para ver os guias da área.</p>
              <button type="button" onClick={() => setQuery("")} className="btn btn-sm btn-outline mt-3">Limpar busca</button>
            </div>
          ) : (
            <ul className="space-y-2">
              {results.map(({ label, article }) => (
                <li key={`${label}-${article.id}`}>
                  <details className="group rounded-xl border border-line bg-surface open:bg-surface-2">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-3 text-sm font-medium text-ink">
                      <span>{article.title}</span>
                      {q ? <span className="shrink-0 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-semibold text-brand">{label}</span> : null}
                    </summary>
                    <ol className="space-y-1.5 px-3.5 pb-3.5 pl-7 text-[13px] text-muted">
                      {article.steps.map((s, i) => (
                        <li key={i} className="list-decimal">{s}</li>
                      ))}
                    </ol>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="border-t border-line px-5 py-3">
          <button
            type="button"
            onClick={() => {
              onClose();
              window.dispatchEvent(new CustomEvent(TOUR_OPEN_EVENT));
            }}
            aria-haspopup="dialog"
            className="btn btn-sm btn-outline w-full"
            data-tour-relaunch
          >
            Refazer o tour de boas-vindas
          </button>
          <p className="mt-2.5 text-[12px] text-faint">
            Não encontrou? Fale com o responsável pela conta da sua clínica. Este painel é atualizado com novos guias.
          </p>
        </div>
      </div>
    </div>,
    document.body,
  );
}
