"use client";

import { createContext, useCallback, useContext, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { bulkConversationOp } from "@/lib/actions/conversations";
import { useToast } from "@/components/ui/Toast";
import { Spinner } from "@/components/ui/SubmitButton";

// Seleção múltipla + ações em lote na lista do inbox (spec §549). O provider
// guarda os ids selecionados; a caixa por linha (RowCheckbox) alterna um id; a
// barra (BulkBar) aplica a ação a todos e mostra o resultado como aviso.

type BulkCtx = {
  selected: Set<string>;
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  clear: () => void;
  setMany: (ids: string[]) => void;
};

const Ctx = createContext<BulkCtx | null>(null);

export function BulkProvider({ children }: { children: React.ReactNode }) {
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const toggle = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const clear = useCallback(() => setSelected(new Set()), []);
  const setMany = useCallback((ids: string[]) => setSelected(new Set(ids)), []);
  const value = useMemo<BulkCtx>(
    () => ({ selected, isSelected: (id) => selected.has(id), toggle, clear, setMany }),
    [selected, toggle, clear, setMany],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function useBulk() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useBulk fora do BulkProvider");
  return ctx;
}

export function RowCheckbox({ id }: { id: string }) {
  const { isSelected, toggle } = useBulk();
  return (
    <input
      type="checkbox"
      aria-label="Selecionar conversa"
      data-bulk-check={id}
      checked={isSelected(id)}
      onChange={() => toggle(id)}
      onClick={(e) => e.stopPropagation()}
      className="h-4 w-4 shrink-0 cursor-pointer rounded border-line-strong accent-brand"
    />
  );
}

// Espaçador no fim da lista: enquanto há seleção, reserva altura rolável para
// que as últimas conversas possam subir acima da barra flutuante (que fica no
// rodapé do painel). Sem seleção, não renderiza nada (zero espaço permanente).
export function BulkListSpacer() {
  const { selected } = useBulk();
  if (selected.size === 0) return null;
  return <li aria-hidden data-bulk-spacer className="h-44 shrink-0" />;
}

export function BulkBar({
  allIds,
  assignees,
  tags,
}: {
  allIds: string[];
  assignees: { id: string; name: string }[];
  tags: { id: string; name: string; color: string }[];
}) {
  const { selected, clear, setMany } = useBulk();
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const count = selected.size;

  if (count === 0) return null;

  function run(fields: Record<string, string>, done: string) {
    const ids = [...selected];
    const fd = new FormData();
    fd.set("ids", ids.join(","));
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    startTransition(async () => {
      try {
        const r = await bulkConversationOp(fd);
        router.refresh();
        if (!r.ok) {
          const msg =
            r.reason === "no_selection" ? "Selecione ao menos uma conversa."
            : r.reason === "none_in_scope" ? "Nenhuma das conversas selecionadas está no seu acesso."
            : r.reason === "invalid_assignee" ? "A pessoa escolhida não está mais ativa."
            : r.reason === "invalid_tag" ? "A etiqueta escolhida não existe mais."
            : "Esta ação em lote não é válida.";
          toast.error(msg);
          return;
        }
        clear();
        const noun = r.affected === 1 ? "conversa atualizada" : "conversas atualizadas";
        if (r.affected < r.requested) {
          toast.info(`${r.affected} de ${r.requested} ${noun} · ${done} (as demais estavam fora do seu acesso)`);
        } else {
          toast.success(`${r.affected} ${noun} · ${done}`);
        }
      } catch {
        toast.error("Não foi possível atualizar as conversas. Tente novamente.");
      }
    });
  }

  const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id));

  // Barra flutuante (overlay) ancorada no rodapé do painel de conversas, NÃO
  // inserida no fluxo: aparecer/sumir não empurra a lista, então as caixas de
  // seleção não mudam de posição ao marcar/desmarcar (sem layout shift). Entra
  // com slide-up. O painel pai precisa ser `relative` (ver mensagens/page.tsx).
  return (
    <div
      data-bulk-bar
      aria-busy={isPending || undefined}
      className="anim-sheet absolute inset-x-2 bottom-2 z-20 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2.5 text-xs shadow-[var(--shadow-pop)]"
    >
      <span className="font-semibold text-brand" data-bulk-count>{count} selecionada(s)</span>
      {isPending ? <Spinner className="text-brand" /> : null}
      <button type="button" disabled={isPending} onClick={() => run({ op: "read" }, "marcadas como lidas")} className="btn btn-xs btn-outline" data-bulk-read>Marcar lida</button>
      <button type="button" disabled={isPending} onClick={() => run({ op: "unread" }, "marcadas como não lidas")} className="btn btn-xs btn-outline">Marcar não lida</button>
      <button type="button" disabled={isPending} onClick={() => run({ op: "resolve" }, "resolvidas")} className="btn btn-xs btn-outline" data-bulk-resolve>Resolver</button>
      <button type="button" disabled={isPending} onClick={() => run({ op: "reopen" }, "reabertas")} className="btn btn-xs btn-outline">Reabrir</button>
      <select
        aria-label="Atribuir selecionadas a"
        data-bulk-assign
        defaultValue=""
        disabled={isPending}
        onChange={(e) => { const v = e.target.value; e.target.value = ""; run({ op: "assign", assigneeId: v }, v ? "atribuídas" : "sem responsável"); }}
        className="select select-xs max-w-[9rem]"
      >
        <option value="" disabled>Atribuir a…</option>
        <option value="">Sem responsável</option>
        {assignees.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </select>
      {tags.length > 0 ? (
        <select
          aria-label="Etiquetar selecionadas"
          data-bulk-tag
          defaultValue=""
          disabled={isPending}
          onChange={(e) => { const v = e.target.value; e.target.value = ""; if (v) run({ op: "tag", tagId: v }, "etiquetadas"); }}
          className="select select-xs max-w-[9rem]"
        >
          <option value="" disabled>Etiquetar…</option>
          {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      ) : null}
      <button type="button" onClick={() => (allSelected ? clear() : setMany(allIds))} className="ml-auto rounded px-2 py-0.5 font-medium text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
        {allSelected ? "Limpar seleção" : "Selecionar todas"}
      </button>
    </div>
  );
}
