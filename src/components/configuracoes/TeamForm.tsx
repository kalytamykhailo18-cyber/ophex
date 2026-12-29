"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createTeam, updateTeam, deleteTeam, type TeamState } from "@/lib/actions/teams";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";
import { IconPlus, IconUsers } from "@/components/icons";

type Clinic = { id: string; name: string };
type PoolMember = { id: string; name: string; role: string };
type Team = {
  id: string;
  name: string;
  description: string | null;
  clinicId: string | null;
  forDistribution: boolean;
  memberIds: string[];
};

const roleLabel: Record<string, string> = {
  owner: "Dono",
  admin: "Administrador",
  manager: "Gerente",
  doctor: "Médico",
  secretary: "Secretária",
};

type Usage = { numbers: number; conversations: number };

export default function TeamForm({
  clinics,
  pool,
  team,
  usage,
}: {
  clinics: Clinic[];
  pool: PoolMember[];
  team?: Team;
  usage?: Usage;
}) {
  const editing = !!team;
  const [state, action] = useActionState<TeamState, FormData>(
    editing ? updateTeam : createTeam,
    undefined,
  );
  const [open, setOpen] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const ref = useRef<HTMLFormElement>(null);
  const { triggerRef, panelRef } = useRevealFocus(open, ref, { onClose: () => { setOpen(false); setDirty(false); } });
  const toast = useToast();
  const lastShown = useRef<TeamState>(undefined);
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(open && dirty);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success(editing ? "Equipe atualizada." : "Equipe criada.");
      setOpen(false);
      setDirty(false);
      if (!editing) ref.current?.reset();
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, editing, toast]);

  if (!editing && !open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-primary">
        <IconPlus className="h-4 w-4" /> Nova equipe
      </button>
    );
  }

  if (editing && !open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-outline">
        Editar equipe
      </button>
    );
  }

  return (
    <form ref={panelRef} action={action} onChange={() => { if (!dirty) setDirty(true); }} className="anim-field card card-pad space-y-4">
      {editing ? <input type="hidden" name="id" value={team!.id} /> : null}
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand">
          <IconUsers className="h-4 w-4" />
        </span>
        <h3 className="text-sm font-semibold text-ink">
          {editing ? `Editar ${team!.name}` : "Nova equipe"}
        </h3>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Nome da equipe</label>
          <input
            name="name"
            required
            defaultValue={team?.name ?? ""}
            placeholder="Ex.: Recepção, Comercial, Fisioterapia"
            className="input"
          />
        </div>
        <div>
          <label className="label">Clínica</label>
          <select name="clinicId" defaultValue={team?.clinicId ?? ""} className="select">
            <option value="">Toda a empresa</option>
            {clinics.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label className="label">Descrição (opcional)</label>
        <input
          name="description"
          defaultValue={team?.description ?? ""}
          placeholder="Para que serve esta equipe"
          className="input"
          maxLength={200}
        />
      </div>

      <label className="flex cursor-pointer items-start gap-2">
        <input
          type="checkbox"
          name="forDistribution"
          defaultChecked={team?.forDistribution ?? false}
          className="mt-0.5 h-4 w-4 accent-brand"
        />
        <span className="text-sm text-ink">
          Usar na distribuição de atendimento
          <span className="mt-0.5 block text-[11px] text-faint">
            Novos contatos e conversas podem ser distribuídos entre os integrantes desta equipe.
          </span>
        </span>
      </label>

      <div>
        <label className="label">Integrantes</label>
        {pool.length === 0 ? (
          <p className="text-[13px] text-faint">Nenhuma pessoa ativa para adicionar ainda.</p>
        ) : (
          <div className="grid gap-1.5 rounded-lg border border-line p-2 sm:grid-cols-2">
            {pool.map((m) => (
              <label key={m.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 transition-colors hover:bg-surface-2 has-[:checked]:bg-brand-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-brand">
                <input
                  type="checkbox"
                  name="member"
                  value={m.id}
                  defaultChecked={team?.memberIds.includes(m.id) ?? false}
                  className="h-4 w-4 accent-brand"
                />
                <span className="min-w-0 flex-1 truncate text-sm text-ink">{m.name}</span>
                <span className="shrink-0 text-[11px] text-faint">{roleLabel[m.role] ?? m.role}</span>
              </label>
            ))}
          </div>
        )}
        <p className="mt-1 text-[11px] text-faint">
          Uma equipe sem integrantes é permitida; você pode adicioná-los depois.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SubmitButton className="btn btn-primary" pendingLabel="Salvando...">
          {editing ? "Salvar alterações" : "Criar equipe"}
        </SubmitButton>
        <button type="button" onClick={() => { setOpen(false); setDirty(false); }} className="btn btn-outline">
          Cancelar
        </button>
        {editing ? (
          <div className="ml-auto">
            {confirmDel ? (
              <div className="flex flex-col items-end gap-2" data-team-delete-confirm>
                {(() => {
                  const u = usage ?? { numbers: 0, conversations: 0 };
                  const parts: string[] = [];
                  if (u.numbers > 0) parts.push(`${u.numbers} ${u.numbers === 1 ? "número de WhatsApp roteia" : "números de WhatsApp roteiam"} para esta equipe`);
                  if (u.conversations > 0) parts.push(`${u.conversations} ${u.conversations === 1 ? "conversa está atribuída" : "conversas estão atribuídas"} a ela`);
                  return parts.length > 0 ? (
                    <p className="anim-field max-w-xs rounded-lg bg-warn-50 px-3 py-2 text-left text-[12px] text-warn" data-team-delete-warning>
                      {parts.join(" e ")}. Ao excluir, {parts.length === 1 ? "esse vínculo volta" : "esses vínculos voltam"} para a fila geral da empresa. Isso não pode ser desfeito.
                    </p>
                  ) : null;
                })()}
                <span className="flex items-center gap-2">
                  <span className="text-[12px] text-muted">Excluir esta equipe?</span>
                  <SubmitButton
                    formAction={deleteTeam}
                    formNoValidate
                    className="btn btn-danger"
                    pendingLabel="Excluindo..."
                  >
                    Confirmar exclusão
                  </SubmitButton>
                  <button type="button" onClick={() => setConfirmDel(false)} className="btn btn-ghost">
                    Não
                  </button>
                </span>
              </div>
            ) : (
              <button type="button" onClick={() => setConfirmDel(true)} className="btn btn-danger-ghost">
                Excluir equipe
              </button>
            )}
          </div>
        ) : null}
      </div>
    </form>
  );
}
