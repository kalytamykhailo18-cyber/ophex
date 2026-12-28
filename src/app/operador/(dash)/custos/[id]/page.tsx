import BackButton from "@/components/BackButton";
import { notFound, redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { getTenantCost } from "@/lib/platform/cost-server";
import { MARGIN_FLAG_LABEL, MARGIN_FLAG_BADGE } from "@/lib/platform/cost";
import { PLANS } from "@/lib/billing";
import { subStatusLabel } from "@/lib/billing";
import { brl } from "@/lib/format";

export const metadata = { title: "Custo do inquilino — Ophex" };

export default async function TenantCostPage({ params }: { params: Promise<{ id: string }> }) {
  const op = await requireOperator();
  if (!canOp(op.role, "billing.manage")) redirect("/operador");
  const { id } = await params;
  const t = await getTenantCost(id);
  if (!t) notFound();

  const rows: { label: string; value: number }[] = [
    { label: "IA", value: t.cost.aiCents },
    { label: "WhatsApp", value: t.cost.waCents },
    { label: "Armazenamento", value: t.cost.storageCents },
    { label: "Infra", value: t.cost.infraCents },
  ];

  return (
    <div className="stagger mx-auto max-w-xl">
      <BackButton fallbackHref="/operador/custos" label="Uso e custo" className="link inline-flex items-center gap-1 text-sm font-medium" />

      <div className="mt-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-ink" data-tenant-name>{t.name}</h1>
          <p className="text-xs text-faint">{t.plan ? PLANS[t.plan].name : "Sem plano"} · {subStatusLabel[t.status] ?? t.status}</p>
        </div>
        <span className={`badge ${MARGIN_FLAG_BADGE[t.flag]}`} data-flag={t.flag}>{MARGIN_FLAG_LABEL[t.flag]}</span>
      </div>

      <div className="stagger-cards mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Tile label="Receita" value={brl(t.revenueCents)} />
        <Tile label="Custo" value={brl(t.cost.totalCents)} />
        <Tile label="Margem" value={brl(t.marginCents)} danger={t.marginCents < 0} />
      </div>

      <section className="card card-pad mt-4" data-breakdown>
        <h2 className="mb-2 text-sm font-semibold">Onde vai o custo</h2>
        <ul className="space-y-1 text-sm">
          {rows.map((r) => (
            <li key={r.label} className="flex justify-between border-b border-line py-1 last:border-0">
              <span className="text-muted">{r.label}</span>
              <span className="text-ink">{brl(r.value)}</span>
            </li>
          ))}
          <li className="flex justify-between pt-1 font-semibold">
            <span className="text-ink">Total</span>
            <span className="text-ink">{brl(t.cost.totalCents)}</span>
          </li>
        </ul>
      </section>

      {t.flag === "loss" && (
        <div className="anim-field mt-4 rounded-lg border border-danger/30 bg-danger-50/50 p-3 text-sm text-danger" data-loss-note>
          Este inquilino custa mais do que paga. Vale uma conversa de upgrade ou um ajuste de limite, em vez de absorver o prejuízo.
        </div>
      )}
      {t.flag === "idle" && (
        <div className="anim-field mt-4 rounded-lg border border-line bg-surface-2 p-3 text-sm text-muted" data-idle-note>
          Ainda não está pagando (teste, suspenso ou cancelado). O custo é esperado nesta fase e não conta como prejuízo.
        </div>
      )}
    </div>
  );
}

function Tile({ label, value, danger }: { label: string; value: string; danger?: boolean }) {
  return (
    <div className="card card-pad">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{label}</div>
      <div className={`mt-1 text-sm font-semibold ${danger ? "text-danger" : "text-ink"}`}>{value}</div>
    </div>
  );
}
