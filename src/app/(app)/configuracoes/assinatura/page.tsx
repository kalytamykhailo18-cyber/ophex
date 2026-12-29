import Link from "next/link";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { invoices } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { brl } from "@/lib/format";
import {
  PLANS,
  METER_LABEL,
  METER_AT_LIMIT,
  meterPct,
  isApproaching,
  isOverLimit,
  subStatusLabel,
  subStatusBadge,
  PLAN_FEATURES,
  ALL_FEATURES,
  FEATURE_LABEL,
  minPlanForFeature,
  isFeatureKey,
  type MeterKey,
  type PlanId,
} from "@/lib/billing";
import { getUsage } from "@/lib/billing-usage";
import {
  getOrCreateSubscription,
  updatePaymentMethod,
  cancelSubscription,
  reactivateSubscription,
  simulateFailedPayment,
  resolvePastDue,
} from "@/lib/actions/billing";
import PlanChange from "@/components/configuracoes/PlanChange";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconWallet } from "@/components/icons";

export const metadata = { title: "Assinatura Ophex" };

const METERS: MeterKey[] = ["users", "messages", "ai", "files"];
const dt = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" });
const invStatus: Record<string, string> = { open: "Em aberto", paid: "Paga", failed: "Falhou", void: "Anulada" };

export default async function AssinaturaPage({ searchParams }: { searchParams: Promise<{ bloqueado?: string }> }) {
  const user = await requireUser();
  // Assinatura do Ophex é do dono (spec 9.3); admin só com concessão explícita.
  await requireCap(user, "billing.manage");
  const sp = await searchParams;

  const sub = await getOrCreateSubscription();
  const [usage, invRows] = await Promise.all([
    getUsage(user),
    db.select().from(invoices).where(eq(invoices.companyId, user.companyId)).orderBy(desc(invoices.issuedAt)),
  ]);

  const plan = PLANS[sub.plan as PlanId];
  const limits = plan.limits;
  const planFeatures = new Set(PLAN_FEATURES[sub.plan as PlanId]);
  const now = new Date();
  const trialDaysLeft = sub.trialEndsAt ? Math.ceil((sub.trialEndsAt.getTime() - now.getTime()) / 86400000) : 0;

  return (
    <div className="stagger">
      <PageHeader Icon={IconWallet} iconColor="#b7791f" title="Assinatura Ophex" subtitle="O plano da sua clínica no Ophex (cobrado via Stripe). Separado das cobranças de pacientes.">
        <Link href="/configuracoes" className="btn btn-outline">Administração</Link>
      </PageHeader>

      {sp.bloqueado && isFeatureKey(sp.bloqueado) ? (
        <div className="anim-field mb-4 rounded-xl border border-warn/30 bg-warn-50 px-4 py-3 text-sm text-warn" data-feature-blocked={sp.bloqueado}>
          {FEATURE_LABEL[sp.bloqueado]} faz parte do plano {PLANS[minPlanForFeature(sp.bloqueado)].name}. Faça upgrade abaixo para liberar.
        </div>
      ) : null}

      {/* Avisos de estado (spec 9.3) */}
      {sub.status === "past_due" ? (
        <div className="mb-4 rounded-xl border border-danger/30 bg-danger-50 px-4 py-3 text-sm text-danger">
          Pagamento da assinatura em atraso. Regularize para evitar a suspensão do espaço de trabalho. Enquanto isso, o acesso continua com avisos.
        </div>
      ) : null}
      {sub.status === "trialing" && sub.trialEndsAt ? (
        <div className="mb-4 rounded-xl border border-brand-100 bg-brand-50 px-4 py-3 text-sm text-brand">
          Período de teste ativo — termina em {dt(sub.trialEndsAt)} ({trialDaysLeft > 0 ? `${trialDaysLeft} dia(s)` : "hoje"}). Adicione um meio de pagamento para continuar sem interrupção.
        </div>
      ) : null}
      {sub.cancelAtPeriodEnd ? (
        <div className="mb-4 rounded-xl border border-warn/30 bg-warn-50 px-4 py-3 text-sm text-warn">
          Cancelamento agendado para o fim do período{sub.currentPeriodEnd ? ` (${dt(sub.currentPeriodEnd)})` : ""}. Você mantém o acesso até lá e pode reativar antes disso.
        </div>
      ) : null}

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-5">
          {/* Plano atual */}
          <div className="card card-pad">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="section-title">Plano {plan.name}</h2>
                <p className="text-sm text-muted">{brl(plan.priceCents)}/mês</p>
              </div>
              <span className={`badge ${subStatusBadge[sub.status]}`}>{subStatusLabel[sub.status]}</span>
            </div>
            {sub.currentPeriodEnd ? <p className="mt-2 text-xs text-faint">Período atual até {dt(sub.currentPeriodEnd)}.</p> : null}
          </div>

          {/* Recursos liberados pelo plano (Fase 7 §6.1) */}
          <div className="card card-pad" data-plan-features>
            <h2 className="section-title mb-3">Recursos do plano</h2>
            <ul className="grid gap-1.5 sm:grid-cols-2">
              {ALL_FEATURES.map((f) => {
                const on = planFeatures.has(f);
                return (
                  <li key={f} className="flex items-center justify-between gap-2 text-sm" data-feature={f} data-feature-on={on ? "yes" : "no"}>
                    <span className={on ? "text-ink" : "text-faint"}>{FEATURE_LABEL[f]}</span>
                    {on ? (
                      <span className="badge badge-success">incluído</span>
                    ) : (
                      <span className="badge badge-muted">{PLANS[minPlanForFeature(f)].name}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Uso vs limites */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Uso do plano</h2>
            <div className="space-y-4">
              {METERS.map((k) => {
                const used = usage[k];
                const limit = limits[k];
                const pct = meterPct(used, limit);
                const approaching = isApproaching(used, limit);
                const over = isOverLimit(used, limit);
                const barColor = over ? "bg-danger" : approaching ? "bg-warn" : "bg-brand";
                return (
                  <div key={k}>
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-ink">{METER_LABEL[k]}</span>
                      <span className={over ? "font-semibold text-danger" : approaching ? "font-semibold text-warn" : "text-muted"}>{used} / {limit}</span>
                    </div>
                    <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-surface-2">
                      <div className={`bar-grow h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
                    </div>
                    {over ? (
                      <p className="mt-1 text-[11px] text-danger">No limite: {METER_AT_LIMIT[k]}</p>
                    ) : approaching ? (
                      <p className="mt-1 text-[11px] text-warn">Perto do limite. Ao atingir: {METER_AT_LIMIT[k]}</p>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Mudança de plano */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Mudar de plano</h2>
            <p className="mb-3 text-xs text-muted">Veja o que cada plano inclui antes de confirmar. Um downgrade que ultrapasse os limites do plano menor explica o que reduzir primeiro.</p>
            <PlanChange current={sub.plan as PlanId} />
          </div>

          {/* Faturas */}
          <div className="card card-pad">
            <h2 className="section-title mb-3">Faturas</h2>
            {invRows.length === 0 ? (
              <p className="text-sm text-muted">Nenhuma fatura ainda.</p>
            ) : (
              <ul className="divide-y divide-line">
                {invRows.map((inv) => (
                  <li key={inv.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <div>
                      <div className="text-ink">{inv.reference}</div>
                      <div className="text-xs text-faint">{inv.issuedAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })} · {brl(inv.amountCents)} · <span className={inv.status === "failed" ? "text-danger" : inv.status === "paid" ? "text-success" : "text-muted"}>{invStatus[inv.status] ?? inv.status}</span></div>
                    </div>
                    <a href={`/configuracoes/assinatura/fatura?id=${inv.id}`} className="btn btn-sm btn-ghost">Baixar</a>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="stagger-cards space-y-5">
          {/* Meio de pagamento */}
          <div className="card card-pad">
            <h3 className="text-sm font-semibold text-ink">Meio de pagamento</h3>
            {sub.paymentLast4 ? (
              <p className="mt-1 text-sm text-muted">{sub.paymentBrand} •••• {sub.paymentLast4}</p>
            ) : (
              <p className="mt-1 text-sm text-warn">Nenhum cartão em arquivo.</p>
            )}
            <form action={updatePaymentMethod} className="mt-3 space-y-2">
              <div><label className="label">Bandeira</label><input name="brand" className="input" placeholder="Ex.: Visa" /></div>
              <div><label className="label">Últimos 4 dígitos</label><input name="last4" inputMode="numeric" required pattern="[0-9]{4}" maxLength={4} title="Informe exatamente os 4 últimos dígitos do cartão." className="input" placeholder="4242" /></div>
              <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Salvando...">Salvar meio de pagamento</SubmitButton>
              <p className="text-[11px] text-faint">Na Fase 4 o cartão é tokenizado no Stripe; aqui guardamos só bandeira e final.</p>
            </form>
          </div>

          {/* Assinatura: cancelar / reativar */}
          <div className="card card-pad space-y-2">
            <h3 className="text-sm font-semibold text-ink">Assinatura</h3>
            {sub.cancelAtPeriodEnd ? (
              <form action={reactivateSubscription}><SubmitButton className="btn btn-sm btn-outline w-full" pendingLabel="Reativando...">Reativar assinatura</SubmitButton></form>
            ) : (
              <ConfirmSubmitButton
                action={cancelSubscription}
                fields={{}}
                triggerLabel="Cancelar ao fim do período"
                triggerClassName="btn btn-sm btn-danger-ghost w-full"
                title="Cancelar a assinatura ao fim do período?"
                description={<>O acesso continua até o fim do período já pago e os dados são mantidos. Você pode reativar a qualquer momento antes disso.</>}
                confirmLabel="Agendar cancelamento"
                successMessage="Assinatura será cancelada ao fim do período."
              />
            )}
            <p className="text-[11px] text-faint">Ao cancelar, o acesso segue até o fim do período pago e os dados são mantidos; é reversível até lá.</p>
          </div>

          {/* Controles de demonstração do ciclo de cobrança (honestos) */}
          <div className="card card-pad space-y-2">
            <h3 className="text-sm font-semibold text-ink">Simulação de cobrança</h3>
            <p className="text-[11px] text-faint">Na Fase 4 estes estados vêm dos webhooks do Stripe. Aqui você simula o ciclo.</p>
            {sub.status === "past_due" ? (
              <form action={resolvePastDue}><SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Regularizando...">Regularizar pagamento</SubmitButton></form>
            ) : (
              <form action={simulateFailedPayment}><SubmitButton className="btn btn-sm btn-ghost w-full" pendingLabel="Processando...">Simular falha de pagamento</SubmitButton></form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
