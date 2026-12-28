"use client";

import { useEffect, useId, useRef, useState } from "react";
import { IconHelp } from "@/components/icons";

// Inline per-field help (spec §144): a small "?" next to a label that opens a
// short plain-language explanation. Accessible: aria-expanded/aria-controls,
// Esc and click-away close, role=tooltip content. Keep the text to one or two
// sentences with a concrete example.
export function FieldHint({ label, children }: { label?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={ref} className="relative inline-flex align-middle" data-field-hint>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls={id}
        aria-label={label ? `Ajuda: ${label}` : "Ajuda deste campo"}
        className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded-full text-faint transition-colors hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-1"
      >
        <IconHelp className="h-4 w-4" />
      </button>
      {open ? (
        <span
          id={id}
          role="tooltip"
          className="anim-pop absolute left-0 top-6 z-30 w-64 origin-top-left rounded-lg border border-line bg-surface p-2.5 text-[12px] font-normal leading-relaxed text-muted shadow-lg"
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}
