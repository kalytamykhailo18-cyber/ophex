import BackButton from "@/components/BackButton";
import { notFound, redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { getPlan } from "@/lib/platform/plans-server";
import { FEATURE_GATES, LIMIT_FIELDS } from "@/lib/platform/plans";
import { updatePlan } from "@/lib/platform/plan-actions";
import { brl } from "@/lib/format";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Editar plano — Ophex" };

type SP = { saved?: string };

export default async function PlanEditPage({ params, searchParams }: { params: Promise<{ key: string }>; searchParams: Promise<SP> }) {
  const op = await requireOperator();
  if (!canOp(op.role, "tenants.plan")) redirect("/operador");
  const { key } = await params;
  const sp = await searchParams;
  const plan = await getPlan(key);
  if (!plan) notFound();

  const limitValue: Record<string, number> = {
    maxUsers: plan.maxUsers,
    maxMessages: plan.maxMessages,
    maxAi: plan.maxAi,
    maxFiles: plan.maxFiles,
  };

  return (
    <div className="stagger mx-auto max-w-2xl">
      <BackButton fallbackHref="/operador/planos" label="Planos" className="link inline-flex items-center gap-1 text-sm font-medium" />
      <h1 className="mt-3 text-lg font-semibold text-ink" data-plan-name>{plan.name}</h1>
      <p className="text-xs text-faint">{plan.key} · {brl(plan.priceCents)}/mês{plan.isDefault ? " · padrão" : ""}{plan.retiredAt ? " · aposentado" : ""}</p>

      {sp.saved && <div className="anim-field mt-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">Plano salvo.</div>}

      {/* Aviso de impacto (spec 15.2): quantos inquilinos a mudança afeta. */}
      <div className="mt-4 rounded-lg border border-line bg-surface-2 p-3 text-sm text-muted" data-impact>
        {plan.subscribers === 0
          ? "Nenhum inquilino está neste plano hoje. A mudança vale só para novas contratações."
          : `${plan.subscribers} inquilino(s) estão neste plano. A mudança vale para novas contratações; os atuais só mudam por migração, para não quebrar o que já contrataram.`}
      </div>

      <form action={updatePlan} className="mt-4 space-y-4" data-edit-form>
        <input type="hidden" name="key" value={plan.key} />

        <section className="card card-pad space-y-3">
          <h2 className="text-sm font-semibold">Nome e preço</h2>
          <div className="flex flex-wrap gap-3">
            <label className="text-xs text-muted">Nome<input name="name" defaultValue={plan.name} required className="input input-sm mt-1 block w-48" /></label>
            <label className="text-xs text-muted">Preço (centavos)<input type="number" name="priceCents" defaultValue={plan.priceCents} min={0} className="input input-sm mt-1 block w-36" /></label>
            <label className="text-xs text-muted">Teste (dias)<input type="number" name="trialDays" defaultValue={plan.trialDays} min={0} max={180} className="input input-sm mt-1 block w-28" /></label>
          </div>
        </section>

        <section className="card card-pad space-y-3">
          <h2 className="text-sm font-semibold">Limites</h2>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {LIMIT_FIELDS.map((f) => (
              <label key={f.key} className="text-xs text-muted">
                {f.label}
                <input type="number" name={f.key} defaultValue={limitValue[f.key]} min={f.min} className="input input-sm mt-1 block w-full" />
              </label>
            ))}
          </div>
        </section>

        <section className="card card-pad space-y-2">
          <h2 className="text-sm font-semibold">Recursos liberados</h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {FEATURE_GATES.map((f) => (
              <label key={f.key} className="flex items-start gap-2 text-sm" data-feature={f.key}>
                <input type="checkbox" name={`feat_${f.key}`} defaultChecked={plan.features.includes(f.key)} className="mt-0.5" />
                <span>
                  <span className="block font-medium text-ink">{f.label}</span>
                  <span className="block text-xs text-faint">{f.desc}</span>
                </span>
              </label>
            ))}
          </div>
        </section>

        <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar plano</SubmitButton>
      </form>
    </div>
  );
}
