"use client";

import { useState, type ReactNode } from "react";

// Simple client tab switcher. The server renders only the panels the viewer is
// permitted to see and passes them in order aligned with `tabs`; this toggles
// which one is visible. Keeping gating on the server means a hidden tab's data
// is never sent to a role that may not see it.
export default function Tabs({
  tabs,
  children,
}: {
  tabs: { id: string; label: string }[];
  children: ReactNode[];
}) {
  const [i, setI] = useState(0);
  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-1 border-b border-line">
        {tabs.map((t, idx) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setI(idx)}
            aria-selected={i === idx}
            className={`-mb-px border-b-2 px-3 py-2 text-sm font-medium transition-colors ${
              i === idx
                ? "border-brand text-brand"
                : "border-transparent text-muted hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div>{children[i]}</div>
    </div>
  );
}
