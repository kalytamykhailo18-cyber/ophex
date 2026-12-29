"use client";

import { useState } from "react";
import { saveUserLayout, saveRoleDefault } from "@/lib/actions/dashboard";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";
import { IconX, IconPlus, IconChevron } from "@/components/icons";

type Tile = { key: string; title: string; desc: string };

// Montador do painel (§14.5): lista ordenada de blocos com adicionar/remover/mover,
// pré-visualização e um campo oculto "tiles" (CSV) enviado à action. Mode "user" =
// painel pessoal; "role" = padrão de um papel (admin), com a opção de aplicar a
// quem já personalizou.
export default function DashboardBuilder({
  mode,
  role,
  initial,
  available,
}: {
  mode: "user" | "role";
  role?: string;
  initial: string[];
  available: Tile[];
}) {
  const baseline = initial.filter((k) => available.some((t) => t.key === k));
  const [order, setOrder] = useState<string[]>(baseline);
  // Avisa ao sair da página com um arranjo de blocos ainda não salvo (mesmo
  // padrão de LeadForm/ChangePasswordForm). O guard só intercepta cliques em
  // links e fechar/recarregar a aba — não bloqueia o submit da server action.
  useUnsavedGuard(order.join(",") !== baseline.join(","));
  const titleOf = (k: string) => available.find((t) => t.key === k)?.title ?? k;
  const selected = new Set(order);
  const notSelected = available.filter((t) => !selected.has(t.key));

  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= order.length) return;
    const next = [...order];
    [next[i], next[j]] = [next[j], next[i]];
    setOrder(next);
  };
  const remove = (k: string) => setOrder(order.filter((x) => x !== k));
  const add = (k: string) => setOrder([...order, k]);

  const action = mode === "role" ? saveRoleDefault : saveUserLayout;

  return (
    <form action={action} className="space-y-4" data-builder={mode}>
      {mode === "role" && <input type="hidden" name="role" value={role} />}
      <input type="hidden" name="tiles" value={order.join(",")} />

      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Blocos no painel</h3>
        {order.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line p-4 text-sm text-faint">Nenhum bloco. Adicione abaixo.</p>
        ) : (
          <ul className="space-y-2">
            {order.map((k, i) => (
              <li key={k} data-tile={k} className="anim-field flex items-center justify-between gap-2 rounded-lg border border-line bg-surface px-3 py-2">
                <span className="text-sm font-medium text-ink">{titleOf(k)}</span>
                <span className="flex items-center gap-1">
                  <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Subir ${titleOf(k)}`} className="btn btn-xs btn-ghost disabled:opacity-30"><IconChevron className="h-3.5 w-3.5 rotate-[-90deg]" /></button>
                  <button type="button" onClick={() => move(i, 1)} disabled={i === order.length - 1} aria-label={`Descer ${titleOf(k)}`} className="btn btn-xs btn-ghost disabled:opacity-30"><IconChevron className="h-3.5 w-3.5 rotate-90" /></button>
                  <button type="button" onClick={() => remove(k)} aria-label={`Remover ${titleOf(k)}`} className="btn btn-xs btn-danger-ghost"><IconX className="h-3.5 w-3.5" /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Disponíveis</h3>
        {notSelected.length === 0 ? (
          <p className="text-xs text-faint">Todos os blocos disponíveis já estão no painel.</p>
        ) : (
          <ul className="space-y-2">
            {notSelected.map((t) => (
              <li key={t.key} data-available={t.key} className="anim-field flex items-center justify-between gap-2 rounded-lg border border-line bg-surface-2/50 px-3 py-2">
                <span>
                  <span className="block text-sm font-medium text-ink">{t.title}</span>
                  <span className="block text-xs text-faint">{t.desc}</span>
                </span>
                <button type="button" onClick={() => add(t.key)} className="btn btn-xs btn-outline"><IconPlus className="h-3.5 w-3.5" /> Adicionar</button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {mode === "role" && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="applyToPersonalized" /> Aplicar também a quem já personalizou o próprio painel
        </label>
      )}

      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">{mode === "role" ? "Salvar padrão do papel" : "Salvar meu painel"}</SubmitButton>
    </form>
  );
}
