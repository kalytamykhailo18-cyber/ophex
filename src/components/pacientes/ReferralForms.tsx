"use client";

import { useActionState, useState } from "react";
import { createReferral, sendExternalReferral, declineReferral, type ReferralState } from "@/lib/actions/referrals";
import { SubmitButton, Spinner } from "@/components/ui/SubmitButton";
import { IconPlus } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";

type Target = { id: string; name: string; role: string; specialty: string | null };

// Criar um encaminhamento (spec 8.10): interno (a outro profissional da clínica,
// que recebe acesso escopado) ou externo (documento para imprimir/enviar).
export function NewReferralButton({
  patientId,
  encounterId,
  targets,
}: {
  patientId: string;
  encounterId?: string;
  targets: Target[];
}) {
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<"internal" | "external">("internal");
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-outline w-full">
        <IconPlus className="h-4 w-4" /> Novo encaminhamento
      </button>
    );
  }
  return (
    <form ref={panelRef} action={createReferral} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3 text-left">
      <input type="hidden" name="patientId" value={patientId} />
      {encounterId ? <input type="hidden" name="encounterId" value={encounterId} /> : null}
      <input type="hidden" name="type" value={type} />

      <div>
        <label className="label">Tipo</label>
        <div className="seg" role="group" aria-label="Tipo de encaminhamento">
          <button type="button" onClick={() => setType("internal")} aria-pressed={type === "internal"} data-active={type === "internal" || undefined} className="seg-item">
            Interno
          </button>
          <button type="button" onClick={() => setType("external")} aria-pressed={type === "external"} data-active={type === "external" || undefined} className="seg-item">
            Externo
          </button>
        </div>
        <p className="mt-1 text-[11px] text-faint">
          {type === "internal"
            ? "Interno: concede ao profissional de destino acesso escopado e auditado a este paciente."
            : "Externo: gera um documento para imprimir/enviar, com consentimento do paciente."}
        </p>
      </div>

      {type === "internal" ? (
        <div>
          <label className="label">Profissional de destino</label>
          <select name="toDoctorId" className="select" required>
            <option value="">— Escolha o profissional —</option>
            {targets.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.specialty ? ` — ${t.specialty}` : ""}
              </option>
            ))}
          </select>
          {targets.length === 0 ? (
            <p className="mt-1 text-[11px] text-warn">Nenhum outro profissional clínico cadastrado para encaminhamento interno.</p>
          ) : null}
        </div>
      ) : (
        <div>
          <label className="label">Profissional ou serviço de destino</label>
          <input name="toExternalName" className="input" placeholder="Ex.: Dr. Paulo Nunes — Reumatologia" />
        </div>
      )}

      <div>
        <label className="label">Especialidade (opcional)</label>
        <input name="specialty" className="input" placeholder="Ex.: Reumatologia" />
      </div>
      <div>
        <label className="label">Motivo do encaminhamento</label>
        <textarea name="reason" rows={2} className="textarea" placeholder="Ex.: Avaliação de artrite inflamatória; dor persistente apesar do tratamento." />
      </div>
      <div>
        <label className="label">Contexto clínico compartilhado (opcional)</label>
        <textarea name="sharedContext" rows={2} className="textarea" placeholder="Ex.: Exames de imagem, história da dor lombar, medicações em uso." />
      </div>
      {type === "internal" ? (
        <div>
          <label className="label">Escopo do acesso concedido (opcional)</label>
          <input name="scope" className="input" placeholder="Ex.: Somente o episódio de lombalgia atual" />
        </div>
      ) : null}

      <div className="flex gap-2">
        <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Criando...">Criar encaminhamento</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}

// Externo: confirmar consentimento e liberar para imprimir/enviar (spec 8.10).
export function SendExternalForm({ referralId }: { referralId: string }) {
  const [state, action, pending] = useActionState<ReferralState, FormData>(sendExternalReferral, undefined);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="referralId" value={referralId} />
      {state?.error ? <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      {state?.ok ? <p className="anim-field rounded-lg bg-success-50 px-3 py-2 text-sm text-success">{state.info}</p> : null}
      <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">
        {pending && <Spinner className="mr-2" />}
        {pending ? "Liberando..." : "Confirmar consentimento e liberar documento"}
      </button>
    </form>
  );
}

// Alvo interno recusa ou devolve, com motivo (notifica quem encaminhou).
export function DeclineReferralForm({ referralId }: { referralId: string }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="btn btn-sm btn-ghost">
        Recusar ou devolver
      </button>
    );
  }
  return (
    <form action={declineReferral} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <input type="hidden" name="referralId" value={referralId} />
      <div>
        <label className="label">Motivo</label>
        <textarea name="declineReason" rows={2} className="textarea" placeholder="Ex.: Caso fora da minha área; sugiro reumatologia." />
      </div>
      <div className="flex gap-2">
        <SubmitButton name="mode" value="decline" className="btn btn-sm btn-danger-ghost">Recusar</SubmitButton>
        <SubmitButton name="mode" value="return" className="btn btn-sm btn-outline">Devolver ao autor</SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-ghost">Cancelar</button>
      </div>
    </form>
  );
}
