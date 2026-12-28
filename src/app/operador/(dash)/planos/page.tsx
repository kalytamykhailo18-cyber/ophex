import Link from "next/link";
import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { listPlans } from "@/lib/platform/plans-server";
import { FEATURE_GATES } from "@/lib/platform/plans";
import { createPlan, setDefaultPlan, retirePlan, restorePlan } from "@/lib/platform/plan-actions";
import { brl } from "@/lib/format";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Planos — Ophex" };

type SP = { saved?: string; err?: string };

const SAVED: Record<string, string> = {
  criado: "Plano criado.",
  salvo: "Plano salvo.",
  padrao: "Plano padrão definido.",
  aposentado: "Plano aposentado. Os assinantes atuais continuam nele.",
  reativado: "Plano reativado.",
};
const ERR: Record<string, string> = {
  dados: "Informe ao menos o nome do plano.",
  existe: "Já existe um plano com essa chave.",
  aposentado: "Não dá para tornar padrão um plano aposentado.",
  padraoretira: "Não dá para aposentar o plano padrão. Defina outro padrão antes.",
};

export default async function PlanosPage({ searchParams }: { searchParams: Promise<SP> }) {
  const op = await requireOperator();
  if (!canOp(op.role, "tenants.plan")) redirect("/operador");
  const sp = await searchParams;
  const plans = await listPlans();

  return (
    <div className="stagger mx-auto max-w-4xl">
      <div className="mb-5 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink">Planos e preços</h1>
          <p className="text-sm text-muted">Os planos que a plataforma vende. Alterações valem para novas contratações; os assinantes atuais só mudam por migração.</p>
        </div>
      </div>

      {sp.saved && SAVED[sp.saved] && <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">{SAVED[sp.saved]}</div>}
      {sp.err && ERR[sp.err] && <div className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">{ERR[sp.err]}</div>}

      <div className="stagger-cards space-y-3">
        {plans.map((p) => (
          <div key={p.key} className={`card card-pad ${p.retiredAt ? "opacity-70" : ""}`} data-plan={p.key}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-ink">{p.name}</span>
                  {p.isDefault && <span className="badge badge-info" data-default>Padrão</span>}
                  {p.retiredAt && <span className="badge badge-muted" data-retired>Aposentado</span>}
                </div>
                <div className="mt-0.5 text-xs text-faint">{p.key} · {brl(p.priceCents)}/mês · teste de {p.trialDays} dia(s)</div>
                <div className="mt-1 text-xs text-muted">
                  {p.maxUsers} usuários · {p.maxMessages} msgs · {p.maxAi} IA · {p.maxFiles} arquivos
                </div>
                <div className="mt-1 text-xs text-faint">
                  {p.features.length === 0 ? "Nenhum recurso extra liberado" : `Recursos: ${p.features.map((f) => FEATURE_GATES.find((g) => g.key === f)?.label ?? f).join(", ")}`}
                </div>
                <div className="mt-1 text-[11px] text-faint" data-subscribers>{p.subscribers} assinante(s) hoje</div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5">
                <Link href={`/operador/planos/${p.key}`} className="btn btn-xs btn-outline">Editar</Link>
                {!p.isDefault && !p.retiredAt && (
                  <form action={setDefaultPlan}><input type="hidden" name="key" value={p.key} /><SubmitButton className="btn btn-xs btn-ghost" pendingLabel="Definindo...">Tornar padrão</SubmitButton></form>
                )}
                {p.retiredAt ? (
                  <form action={restorePlan}><input type="hidden" name="key" value={p.key} /><SubmitButton className="btn btn-xs btn-ghost" pendingLabel="Reativando...">Reativar</SubmitButton></form>
                ) : (
                  <form action={retirePlan}><input type="hidden" name="key" value={p.key} /><SubmitButton className="btn btn-xs btn-danger-ghost" pendingLabel="Aposentando...">Aposentar</SubmitButton></form>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Criar plano */}
      <section className="card card-pad mt-5" data-create>
        <h2 className="mb-1 text-sm font-semibold">Novo plano</h2>
        <p className="mb-3 text-xs text-muted">Crie o plano com nome e preço; os limites e recursos você ajusta na edição.</p>
        <form action={createPlan} className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted">Nome<input name="name" required className="input input-sm mt-1 block w-44" /></label>
          <label className="text-xs text-muted">Chave (opcional)<input name="key" placeholder="ex: starter" className="input input-sm mt-1 block w-36" /></label>
          <label className="text-xs text-muted">Preço (centavos)<input type="number" name="priceCents" defaultValue={0} min={0} className="input input-sm mt-1 block w-32" /></label>
          <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Criando...">Criar plano</SubmitButton>
        </form>
      </section>
    </div>
  );
}
