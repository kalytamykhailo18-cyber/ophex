"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { changePlan, type BillingState } from "@/lib/actions/billing";
import { PLANS, PLAN_ORDER, type PlanId } from "@/lib/billing";
import { brl } from "@/lib/format";
import { useToast } from "@/components/ui/Toast";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

export default function PlanChange({ current }: { current: PlanId }) {
  const [state, formAction, isPending] = useActionState<BillingState, FormData>(changePlan, undefined);
  const toast = useToast();
  const last = useRef<BillingState>(undefined);
  // Plano-alvo em confirmação (diálogo aberto quando != null).
  const [target, setTarget] = useState<PlanId | null>(null);
  useEffect(() => {
    if (!state || state === last.current) return;
    last.current = state;
    // Chegou um resultado: fecha o diálogo e avisa. Um downgrade acima dos limites
    // volta como state.error (o servidor explica o que reduzir), então NÃO tratamos
    // como sucesso — é o motivo de o changePlan não poder usar ConfirmSubmitButton,
    // que mostraria "sucesso" de qualquer jeito.
    setTarget(null);
    if (state.error) toast.error(state.error);
    else if (state.info) { if (state.ok) toast.success(state.info); else toast.info(state.info); }
  }, [state, toast]);

  const t = target ? PLANS[target] : null;
  const isDowngrade = target ? PLAN_ORDER.indexOf(target) < PLAN_ORDER.indexOf(current) : false;

  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        {PLAN_ORDER.map((id) => {
          const p = PLANS[id];
          const isCurrent = id === current;
          return (
            <div key={id} className={`card card-pad ${isCurrent ? "ring-2 ring-brand" : ""}`}>
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-ink">{p.name}</h4>
                {isCurrent ? <span className="badge badge-info">Atual</span> : null}
              </div>
              <div className="mt-1 font-display text-xl font-bold text-ink">{brl(p.priceCents)}<span className="text-xs font-normal text-faint">/mês</span></div>
              <ul className="mt-2 space-y-1 text-xs text-muted">
                {p.highlights.map((h) => <li key={h}>· {h}</li>)}
              </ul>
              {!isCurrent ? (
                // Confirma antes de aplicar (§137): mudar de plano altera a cobrança
                // e, no downgrade, reduz limites/recursos — coerente com o "Cancelar
                // assinatura" ao lado, que também confirma.
                <button
                  type="button"
                  onClick={() => setTarget(id)}
                  aria-haspopup="dialog"
                  data-plan-change={id}
                  className="btn btn-sm btn-outline mt-3 w-full"
                >
                  {`Mudar para ${p.name}`}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>

      <ConfirmDialog
        open={target !== null}
        danger={isDowngrade}
        pending={isPending}
        title={t ? `Mudar para o plano ${t.name}?` : ""}
        description={
          t ? (
            isDowngrade ? (
              <>O plano <strong>{t.name}</strong> custa {brl(t.priceCents)}/mês e tem limites menores. Recursos exclusivos de planos superiores deixam de ficar disponíveis. Se o uso atual passar dos limites do {t.name}, a mudança é bloqueada e explicamos o que reduzir primeiro.</>
            ) : (
              <>O plano <strong>{t.name}</strong> passa a custar {brl(t.priceCents)}/mês e libera mais recursos e limites. A cobrança é ajustada via Stripe.</>
            )
          ) : ""
        }
        confirmLabel={t ? `Mudar para ${t.name}` : "Confirmar"}
        cancelLabel="Voltar"
        onConfirm={() => {
          if (!target) return;
          const fd = new FormData();
          fd.set("plan", target);
          formAction(fd);
        }}
        onClose={() => {
          if (!isPending) setTarget(null);
        }}
      />
    </div>
  );
}
