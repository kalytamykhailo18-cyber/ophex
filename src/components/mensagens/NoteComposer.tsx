"use client";

import { useRef, useState } from "react";
import { addConversationNote } from "@/lib/actions/conversations";
import { SubmitButton } from "@/components/ui/SubmitButton";

// Nota interna com @menção (spec §558): ao digitar "@" abre a lista de colegas;
// escolher um insere "@Nome" e registra o id. Ao salvar, os colegas mencionados
// recebem um aviso no app. Mantém os seletores da suíte (data-note-input,
// name="noteBody", botão "Salvar nota" dentro de [data-notes-panel]).
export default function NoteComposer({
  conversationId,
  colleagues,
}: {
  conversationId: string;
  colleagues: { id: string; name: string }[];
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [mentioned, setMentioned] = useState<Set<string>>(new Set());
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuQuery, setMenuQuery] = useState("");

  // Recorta o "@token" imediatamente antes do cursor (sem espaços).
  function refreshMenu(value: string, caret: number) {
    const upto = value.slice(0, caret);
    const at = upto.lastIndexOf("@");
    if (at !== -1) {
      const token = upto.slice(at + 1);
      if (!/\s/.test(token)) {
        setMenuQuery(token.toLowerCase());
        setMenuOpen(true);
        return;
      }
    }
    setMenuOpen(false);
  }

  function onChange(e: React.ChangeEvent<HTMLInputElement>) {
    setText(e.target.value);
    refreshMenu(e.target.value, e.target.selectionStart ?? e.target.value.length);
  }

  function applyMention(c: { id: string; name: string }) {
    const el = inputRef.current;
    const caret = el?.selectionStart ?? text.length;
    const upto = text.slice(0, caret);
    const at = upto.lastIndexOf("@");
    if (at === -1) return;
    const before = text.slice(0, at);
    const after = text.slice(caret);
    const inserted = `@${c.name} `;
    const next = `${before}${inserted}${after}`;
    setText(next);
    setMentioned((m) => new Set(m).add(c.id));
    setMenuOpen(false);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      const pos = (before + inserted).length;
      el.setSelectionRange(pos, pos);
    });
  }

  // Só envia como menção quem ainda aparece como "@Nome" no texto final.
  const activeMentions = colleagues.filter((c) => mentioned.has(c.id) && text.includes(`@${c.name}`)).map((c) => c.id);

  const filtered = colleagues.filter((c) => !menuQuery || c.name.toLowerCase().includes(menuQuery)).slice(0, 6);

  async function submitNote(fd: FormData) {
    await addConversationNote(fd);
    setText("");
    setMentioned(new Set());
    setMenuOpen(false);
    setMenuQuery("");
  }

  return (
    <form action={submitNote} className="relative flex gap-2">
      <input type="hidden" name="conversationId" value={conversationId} />
      <input type="hidden" name="mentions" value={activeMentions.join(",")} />
      <div className="relative min-w-0 flex-1">
        <input
          ref={inputRef}
          name="noteBody"
          required
          autoComplete="off"
          value={text}
          onChange={onChange}
          onBlur={() => setTimeout(() => setMenuOpen(false), 120)}
          placeholder="Escreva uma nota interna. Use @ para mencionar um colega."
          className="w-full rounded-lg border border-line-strong bg-surface px-2 py-1 text-xs outline-none focus:border-brand"
          data-note-input
        />
        {menuOpen ? (
          <ul data-mention-menu className="anim-pop origin-bottom-left absolute bottom-full left-0 z-30 mb-1 max-h-48 w-56 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-[var(--shadow-lift)]">
            {filtered.length === 0 ? (
              <li data-mention-empty className="px-2 py-1.5 text-[11px] text-faint">
                {menuQuery ? `Nenhum colega com "${menuQuery}".` : "Nenhum colega para mencionar."}
              </li>
            ) : filtered.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  data-mention-option={c.id}
                  onMouseDown={(e) => { e.preventDefault(); applyMention(c); }}
                  className="block w-full truncate rounded px-2 py-1 text-left text-[11px] text-ink transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
                >
                  {c.name}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Salvando...">Salvar nota</SubmitButton>
    </form>
  );
}
