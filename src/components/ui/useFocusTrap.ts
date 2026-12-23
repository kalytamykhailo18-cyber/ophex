"use client";

import { useEffect, type RefObject } from "react";

// Keeps keyboard focus inside an open overlay (modal dialog, slide-in drawer):
// Tab from the last focusable wraps to the first and Shift+Tab from the first
// wraps to the last, so focus can never land on the inert page behind an
// aria-modal surface. Tab-only by design — each caller keeps its own Esc-to-
// close, initial focus, and focus-restore logic, so this composes with them
// without fighting over those concerns.
//
// Elements with tabindex="-1" are skipped (e.g. combobox options driven by
// aria-activedescendant), so a listbox-style overlay traps on its input alone.
export function useFocusTrap(active: boolean, panelRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Tab") return;
      const panel = panelRef.current;
      if (!panel) return;
      const f = [
        ...panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]',
        ),
      ].filter((el) => el.tabIndex >= 0);
      if (f.length === 0) return;
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, panelRef]);
}
