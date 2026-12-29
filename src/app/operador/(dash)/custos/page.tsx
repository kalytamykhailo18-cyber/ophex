import Link from "next/link";
import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { getPlatformCost } from "@/lib/platform/cost-server";
import { MARGIN_FLAG_LABEL, MARGIN_FLAG_BADGE } from "@/lib/platform/cost";
import { PLANS } from "@/lib/billing";
import { brl } from "@/lib/format";

export const metadata = { title: "Uso e custo — Ophex" };

function pct(n: number): string {
  return `${(n * 100).toFixed(0)}%`;
}

export default async function CustosPage() {
  const op = await requireOperator();
  if (!canOp(op.role, "billing.manage")) redirect("/operador");

  const c = await getPlatformCost();
  const marginRatio = c.totalRevenueCents > 0 ? c.totalMarginCents / c.totalRevenueCents : 0;

  return (
    <div className="stagger mx-auto max-w-5xl">
      <div className="mb-5">
        <h1 className="text-lg font-semibold text-ink">Uso e custo</h1>
        <p className="text-sm text-muted">O que cada clínica custa (IA, WhatsApp, armazenamento, infra) contra a receita que paga. Protege a margem e alimenta as decisões de preço e limite.</p>
      </div>

      {c.alert && (
        <div className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn" data-alert>
          Atenção: a margem da plataforma está apertada. Revise preços, limites ou os inquilinos que dão prejuízo abaixo.
        </div>
      )}

      <div className="stagger-cards grid grid-cols-2 gap-3 sm:grid-cols-4" data-summary>
        <Tile label="Receita (MRR)" value={brl(c.totalRevenueCents)} />
        <Tile label="Custo estimado" value={brl(c.totalCostCents)} />
        <Tile label="Margem" value={brl(c.totalMarginCents)} />
        <Tile label="Margem %" value={pct(marginRatio)} />
      </div>

      <section className="card card-pad mt-5">
        <h2 className="mb-2 text-sm font-semibold">Por inquilino {c.lossCount > 0 ? `· ${c.lossCount} dando prejuízo` : ""}</h2>
        {c.tenants.length === 0 ? (
          <p className="text-sm text-muted" data-no-tenants>Nenhuma clínica com receita ou custo apurado ainda. Os números aparecem aqui conforme as contas começam a usar a plataforma.</p>
        ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="text-left text-xs text-muted">
                <th className="p-2 font-medium">Clínica</th>
                <th className="p-2 font-medium">Plano</th>
                <th className="p-2 font-medium">Receita</th>
                <th className="p-2 font-medium">IA</th>
                <th className="p-2 font-medium">WhatsApp</th>
                <th className="p-2 font-medium">Armazen.</th>
                <th className="p-2 font-medium">Custo total</th>
                <th className="p-2 font-medium">Margem</th>
                <th className="p-2 font-medium">Situação</th>
              </tr>
            </thead>
            <tbody className="stagger-cards">
              {c.tenants.map((t) => (
                <tr key={t.companyId} data-tenant={t.companyId} className="border-t border-line">
                  <td className="p-2"><Link href={`/operador/custos/${t.companyId}`} className="link font-medium">{t.name}</Link></td>
                  <td className="p-2 text-muted">{t.plan ? PLANS[t.plan].name : "—"}</td>
                  <td className="p-2 text-muted">{brl(t.revenueCents)}</td>
                  <td className="p-2 text-muted">{brl(t.cost.aiCents)}</td>
                  <td className="p-2 text-muted">{brl(t.cost.waCents)}</td>
                  <td className="p-2 text-muted">{brl(t.cost.storageCents)}</td>
                  <td className="p-2 text-muted">{brl(t.cost.totalCents)}</td>
                  <td className={`p-2 font-medium ${t.marginCents < 0 ? "text-danger" : "text-ink"}`}>{brl(t.marginCents)}</td>
                  <td className="p-2"><span className={`badge ${MARGIN_FLAG_BADGE[t.flag]}`} data-flag={t.flag}>{MARGIN_FLAG_LABEL[t.flag]}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        )}
      </section>
    </div>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="card card-pad">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{label}</div>
      <div className="mt-1 text-sm font-semibold text-ink">{value}</div>
    </div>
  );
}
