"use client";

import { useEffect, useRef, type RefObject } from "react";

// Focus management for "reveal form" disclosures: a trigger button that is
// replaced by an inline form when `open` is true, and swaps back when closed.
//
// Without this, keyboard and screen-reader users lose their place on both
// transitions (focus falls back to <body>). This hook:
//   - on open: moves focus to the first real field inside the revealed panel,
//   - on close: returns focus to the trigger button (which has re-mounted).
//
// Usage:
//   const { triggerRef, panelRef } = useRevealFocus(open);
//   if (!open) return <button ref={triggerRef} onClick={() => setOpen(true)} />;
//   return <form ref={panelRef}> ... </form>;
//
// The panel element defaults to a <form>; pass a different element type if the
// revealed panel is not a form. If the component already keeps a ref to the
// panel (e.g. a form ref from useInlineValidation), pass it as `externalPanelRef`
// so a single ref drives both and the element is not double-reffed.
//
// `focusPanel` moves focus to the panel container itself (which must carry
// tabIndex={-1}) instead of the first field. Use it when the first focusable
// control would be a poor or risky landing spot — e.g. a "fechar" button at the
// top of a tool panel, or a destructive submit in a confirmation panel — so the
// screen reader announces the panel's heading first and the user tabs in from
// the top rather than landing on an action.
export function useRevealFocus<P extends HTMLElement = HTMLFormElement>(
  open: boolean,
  externalPanelRef?: RefObject<P | null>,
  options?: { focusPanel?: boolean; onClose?: () => void },
) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const internalPanelRef = useRef<P>(null);
  const panelRef = externalPanelRef ?? internalPanelRef;
  const focusPanel = options?.focusPanel ?? false;
  const onClose = options?.onClose;
  // Start aligned with the initial `open` so the first mount never steals focus.
  const prevOpen = useRef(open);

  useEffect(() => {
    if (open && !prevOpen.current) {
      const panel = panelRef.current;
      if (panel) {
        if (focusPanel) {
          // Land on the panel container (tabIndex={-1}); SR reads from the top.
          panel.focus();
        } else {
          // Just opened: focus the first focusable field in the panel (skipping
          // hidden inputs), falling back to the panel itself if it has none.
          const first = panel.querySelector<HTMLElement>(
            'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          );
          first?.focus();
        }
      }
    } else if (!open && prevOpen.current) {
      // Just closed: return focus to the trigger that reappeared.
      triggerRef.current?.focus();
    }
    prevOpen.current = open;
  }, [open]);

  // Escape fecha o painel revelado (affordance esperada em disclosures inline),
  // quando o caller fornece onClose. O listener fica no proprio painel, entao so
  // age enquanto o foco esta dentro dele; um dropdown nativo (select) consome o
  // Escape antes de borbulhar, preservando o comportamento do navegador.
  useEffect(() => {
    if (!open || !onClose) return;
    const panel = panelRef.current;
    if (!panel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    panel.addEventListener("keydown", onKey);
    return () => panel.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, onClose]);

  return { triggerRef, panelRef };
}
