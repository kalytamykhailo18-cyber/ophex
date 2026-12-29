"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

// Simple client tab switcher. The server renders only the panels the viewer is
// permitted to see and passes them in order aligned with `tabs`; this toggles
// which one is visible. Keeping gating on the server means a hidden tab's data
// is never sent to a role that may not see it.
//
// A11y: implements the WAI-ARIA tabs pattern — tablist/tab/tabpanel roles,
// roving tabindex (only the active tab is in the Tab order), and arrow/Home/End
// keyboard navigation between tabs with focus following selection. Only the
// active panel is mounted (preserves the server-gating note above); its
// aria-labelledby tracks the active tab. ids are scoped with useId so multiple
// Tabs on one page never collide.
export default function Tabs({
  tabs,
  children,
  label,
}: {
  tabs: { id: string; label: string }[];
  children: ReactNode[];
  // Nome acessível da faixa de abas (aria-label do tablist). Sem ele, um leitor
  // de tela anuncia só "lista de abas", sem contexto de qual seção é.
  label?: string;
}) {
  const [i, setI] = useState(0);
  const uid = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const tabId = (id: string) => `${uid}-tab-${id}`;
  const panelId = `${uid}-panel`;

  const move = (to: number) => {
    const n = (to + tabs.length) % tabs.length;
    setI(n);
    tabRefs.current[n]?.focus();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    switch (e.key) {
      case "ArrowRight":
      case "ArrowDown":
        e.preventDefault();
        move(idx + 1);
        break;
      case "ArrowLeft":
      case "ArrowUp":
        e.preventDefault();
        move(idx - 1);
        break;
      case "Home":
        e.preventDefault();
        move(0);
        break;
      case "End":
        e.preventDefault();
        move(tabs.length - 1);
        break;
    }
  };

  return (
    <div>
      <div role="tablist" aria-orientation="horizontal" aria-label={label} className="vtabs mb-4">
        {tabs.map((t, idx) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            id={tabId(t.id)}
            aria-controls={panelId}
            aria-selected={i === idx}
            tabIndex={i === idx ? 0 : -1}
            onClick={() => setI(idx)}
            onKeyDown={(e) => onKeyDown(e, idx)}
            className="vtab"
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabs[i] ? tabId(tabs[i].id) : undefined}
        tabIndex={0}
      >
        {/* key={i} força remontar ao trocar de aba, então a entrada (fade-up
            curto, ciente de prefers-reduced-motion) toca a cada troca — a
            transição deixa claro que o conteúdo mudou, não só o rótulo da aba. */}
        <div key={i} className="anim-field">{children[i]}</div>
      </div>
    </div>
  );
}
