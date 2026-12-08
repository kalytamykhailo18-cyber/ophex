"use client";

import { useActionState } from "react";
import { changePlan, type BillingState } from "@/lib/actions/billing";
import { PLANS, PLAN_ORDER, type PlanId } from "@/lib/billing";
import { brl } from "@/lib/format";

export default function PlanChange({ current }: { current: PlanId }) {
  const [state, action, pending] = useActionState<BillingState, FormData>(changePlan, undefined);
  return (
    <div className="space-y-3">
      {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
      {state?.info ? <p className="rounded-lg bg-success-50 px-3 py-2 text-sm text-success">{state.info}</p> : null}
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
                  <button type="submit" disabled={pending} className="btn btn-sm btn-outline w-full">{pending ? "Aplicando..." : `Mudar para ${p.name}`}</button>
                </form>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
