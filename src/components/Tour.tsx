"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";
import { WELCOME_TOUR } from "@/lib/tour-content";
import { IconX } from "@/components/icons";
import { useFocusTrap } from "@/components/ui/useFocusTrap";
import { useDelayedUnmount } from "@/components/ui/useDelayedUnmount";

// Event other components dispatch to relaunch the tour (e.g. the Help panel).
export const TOUR_OPEN_EVENT = "ophex:tour:open";

// First-run welcome tour (§144). Auto-opens once on the dashboard for a user who
// has not seen it; can be relaunched from the Help panel. Persists "seen" on the
// server (markSeenAction) so it never auto-reappears. Accessible (role=dialog,
// focus trap, Esc) and animated.
export default function Tour({
  initiallySeen,
  markSeenAction,
}: {
  initiallySeen: boolean;
  markSeenAction: () => Promise<void>;
}) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const [, startTransition] = useTransition();
  const seenRef = useRef(initiallySeen);
  const panelRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const { mounted, leaving } = useDelayedUnmount(open);

  // Auto-open once for a brand-new user landing on the dashboard.
  useEffect(() => {
    if (!seenRef.current && pathname === "/dashboard") {
      setStep(0);
      setOpen(true);
    }
  }, [pathname]);

  // Relaunch from elsewhere (Help panel), regardless of where we are.
  useEffect(() => {
    function onOpen() {
      setStep(0);
      setOpen(true);
    }
    window.addEventListener(TOUR_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(TOUR_OPEN_EVENT, onOpen);
  }, []);

  function persistSeen() {
    if (seenRef.current) return;
    seenRef.current = true;
    startTransition(async () => {
      try {
        await markSeenAction();
      } catch {
        // Non-critical: the tour will simply show again next time.
        seenRef.current = false;
      }
    });
  }

  function close() {
    setOpen(false);
    persistSeen();
  }

  const total = WELCOME_TOUR.length;
  const isLast = step >= total - 1;

  useEffect(() => {
    if (!open) return;
    restoreFocus.current = (document.activeElement as HTMLElement) ?? null;
    const t = setTimeout(() => nextRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      restoreFocus.current?.focus?.();
    };
  }, [open]);

  useFocusTrap(open, panelRef);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  if ((!open && !mounted) || typeof document === "undefined") return null;
  const current = WELCOME_TOUR[step];

  return createPortal(
    <div
      className={`fixed inset-0 z-[85] flex items-end justify-center bg-black/50 p-0 sm:items-center sm:p-4 ${
        leaving ? "anim-backdrop-out pointer-events-none" : "anim-backdrop"
      }`}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-hidden={leaving || undefined}
        data-tour
        className={`w-full max-w-md rounded-t-2xl border border-line bg-surface p-5 shadow-2xl sm:rounded-2xl ${
          leaving ? "anim-dialog-out" : "anim-dialog"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-brand">
            Passo {step + 1} de {total}
          </span>
          <button
            type="button"
            onClick={close}
            aria-label="Fechar tour"
            className="-mr-1 -mt-1 flex h-8 w-8 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
          >
            <IconX className="h-4 w-4" />
          </button>
        </div>

        {/* key forces the fade animation to replay on each step change */}
        <div key={step} className="anim-field mt-2">
          <h2 id="tour-title" className="text-lg font-semibold text-ink">{current.title}</h2>
          <p className="mt-2 text-sm leading-relaxed text-muted">{current.body}</p>
        </div>

        <div className="mt-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5" aria-hidden>
            {WELCOME_TOUR.map((_, i) => (
              <span
                key={i}
                className={`h-1.5 rounded-full transition-all duration-200 ${i === step ? "w-5 bg-brand" : "w-1.5 bg-line-strong"}`}
              />
            ))}
          </div>
          <div className="flex items-center gap-2">
            {step > 0 ? (
              <button type="button" onClick={() => setStep((s) => s - 1)} className="btn btn-sm btn-ghost">
                Voltar
              </button>
            ) : (
              <button type="button" onClick={close} className="btn btn-sm btn-ghost">
                Pular
              </button>
            )}
            <button
              ref={nextRef}
              type="button"
              onClick={() => (isLast ? close() : setStep((s) => s + 1))}
              className="btn btn-sm btn-primary"
            >
              {isLast ? "Concluir" : "Próximo"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
