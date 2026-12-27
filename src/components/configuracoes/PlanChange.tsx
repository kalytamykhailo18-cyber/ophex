"use client";

import { useActionState, useEffect, useRef } from "react";
import { changePlan, type BillingState } from "@/lib/actions/billing";
import { PLANS, PLAN_ORDER, type PlanId } from "@/lib/billing";
import { brl } from "@/lib/format";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";

export default function PlanChange({ current }: { current: PlanId }) {
  const [state, action] = useActionState<BillingState, FormData>(changePlan, undefined);
  const toast = useToast();
  const last = useRef<BillingState>(undefined);
  useEffect(() => {
    if (!state || state === last.current) return;
    last.current = state;
    if (state.error) toast.error(state.error);
    else if (state.info) { if (state.ok) toast.success(state.info); else toast.info(state.info); }
  }, [state, toast]);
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
                <form action={action} className="mt-3">
                  <input type="hidden" name="plan" value={id} />
                  <SubmitButton className="btn btn-sm btn-outline w-full" pendingLabel="Aplicando...">{`Mudar para ${p.name}`}</SubmitButton>
                </form>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
