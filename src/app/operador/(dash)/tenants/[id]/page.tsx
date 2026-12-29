import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { getTenant } from "@/lib/platform/tenants";
import { suspendTenant, reactivateTenant, extendTrial, changePlan, openSupportAccess } from "@/lib/platform/actions";
import { PLANS, PLAN_ORDER, subStatusLabel, subStatusBadge } from "@/lib/billing";
import { brl } from "@/lib/format";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Inquilino — Ophex" };

type SP = { saved?: string; err?: string };

function fmtDateTime(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}
function fmtDate(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
}

const SAVED_MSG: Record<string, string> = {
  suspend: "Inquilino suspenso.",
  reactivate: "Inquilino reativado.",
  trial: "Teste estendido.",
  plan: "Plano alterado.",
  support: "Acesso de suporte registrado.",
};
const ERR_MSG: Record<string, string> = {
  motivo: "Informe o motivo para registrar a ação.",
  dias: "Informe um número de dias entre 1 e 180.",
  plano: "Plano inválido.",
};

export default async function TenantDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const op = await requireOperator();
  const { id } = await params;
  const sp = await searchParams;
  const t = await getTenant(id);
  if (!t) notFound();

  const maySuspend = canOp(op.role, "tenants.suspend");
  const mayPlan = canOp(op.role, "tenants.plan");
  const maySupport = canOp(op.role, "support.access");
  const readOnly = !maySuspend && !mayPlan && !maySupport;

  return (
    <div className="stagger mx-auto max-w-3xl">
      <BackButton fallbackHref="/operador" label="Inquilinos" className="link inline-flex items-center gap-1 text-sm font-medium" />

      <div className="mt-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-ink" data-tenant-name>{t.name}</h1>
          <p className="text-xs text-faint">Criada em {fmtDate(t.createdAt)} · última atividade {fmtDate(t.lastActiveAt)}</p>
        </div>
        <span className={`badge ${subStatusBadge[t.status] ?? "badge-muted"}`} data-status={t.status}>{subStatusLabel[t.status] ?? t.status}</span>
      </div>

      {sp.saved && SAVED_MSG[sp.saved] && <div className="anim-field mt-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">{SAVED_MSG[sp.saved]}</div>}
      {sp.err && ERR_MSG[sp.err] && <div className="anim-field mt-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">{ERR_MSG[sp.err]}</div>}

      {/* Metadados (spec 15.0: operador trabalha com metadados por padrão) */}
      <div className="stagger-cards mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Plano" value={t.plan ? PLANS[t.plan].name : "—"} />
        <Stat label="Mensalidade" value={t.priceCents != null ? brl(t.priceCents) : "—"} />
        <Stat label="Usuários" value={`${t.users}${t.userLimit ? ` / ${t.userLimit}` : ""}`} />
        <Stat label="Clínicas" value={String(t.clinics)} />
        <Stat label="Pacientes" value={String(t.patients)} />
        <Stat label="Teste até" value={fmtDate(t.trialEndsAt)} />
      </div>

      {t.status === "suspended" && t.suspendReason && (
        <div className="anim-field mt-4 rounded-lg border border-danger/30 bg-danger-50/50 p-3 text-sm text-danger" data-suspend-reason>
          Suspenso. Motivo: {t.suspendReason}
        </div>
      )}

      {readOnly ? (
        <div className="anim-field mt-5 rounded-lg border border-line bg-surface-2 p-3 text-sm text-muted">Seu papel vê os dados do inquilino, mas não executa ações de ciclo de vida.</div>
      ) : (
        <div className="mt-5 space-y-4">
          {/* Suspender / reativar */}
          {maySuspend && (
            <section className="card card-pad" data-action="suspension">
              <h2 className="mb-1 text-sm font-semibold">Suspensão</h2>
              {t.status === "suspended" ? (
                <>
                  <p className="mb-3 text-xs text-muted">O inquilino está suspenso. A clínica vê a mensagem de espaço suspenso e o dono vê a cobrança. Os dados são preservados.</p>
                  <form action={reactivateTenant}>
                    <input type="hidden" name="id" value={t.id} />
                    <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Reativando...">Reativar inquilino</SubmitButton>
                  </form>
                </>
              ) : (
                <>
                  <p className="mb-3 text-xs text-muted">Suspender preserva os dados e é reversível. A clínica passa a ver a mensagem de espaço suspenso. O motivo fica registrado.</p>
                  <form action={suspendTenant} className="space-y-2" data-suspend-form>
                    <input type="hidden" name="id" value={t.id} />
                    <textarea name="reason" rows={2} placeholder="Motivo da suspensão" className="textarea w-full" aria-label="Motivo da suspensão" />
                    <SubmitButton className="btn btn-sm btn-danger-ghost" pendingLabel="Suspendendo...">Suspender inquilino</SubmitButton>
                  </form>
                </>
              )}
            </section>
          )}

          {/* Plano e teste */}
          {mayPlan && (
            <section className="card card-pad" data-action="plan">
              <h2 className="mb-1 text-sm font-semibold">Plano e teste</h2>
              <p className="mb-3 text-xs text-muted">Trocar o plano tem efeito na cobrança. Estender o teste adia o fim do período gratuito.</p>
              <form action={changePlan} className="mb-3 flex flex-wrap items-center gap-2" data-plan-form>
                <input type="hidden" name="id" value={t.id} />
                <select name="plan" defaultValue={t.plan ?? "profissional"} className="select max-w-[200px]" aria-label="Plano">
                  {PLAN_ORDER.map((p) => (
                    <option key={p} value={p}>{PLANS[p].name} · {brl(PLANS[p].priceCents)}</option>
                  ))}
                </select>
                <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Alterando...">Alterar plano</SubmitButton>
              </form>
              <form action={extendTrial} className="flex flex-wrap items-center gap-2" data-trial-form>
                <input type="hidden" name="id" value={t.id} />
                <label className="flex items-center gap-1 text-xs text-muted">
                  Estender o teste em
                  <input type="number" name="days" defaultValue={14} min={1} max={180} className="input input-xs w-20" aria-label="Dias" />
                  dias
                </label>
                <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Estendendo...">Estender teste</SubmitButton>
              </form>
            </section>
          )}

          {/* Acesso de suporte */}
          {maySupport && (
            <section className="card card-pad" data-action="support">
              <h2 className="mb-1 text-sm font-semibold">Acesso de suporte</h2>
              <p className="mb-3 text-xs text-muted">Abrir acesso exige um motivo, fica registrado e é auditado. Não expõe o conteúdo de prontuários.</p>
              <form action={openSupportAccess} className="space-y-2" data-support-form>
                <input type="hidden" name="id" value={t.id} />
                <textarea name="reason" rows={2} placeholder="Motivo do acesso de suporte" className="textarea w-full" aria-label="Motivo do acesso" />
                <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Registrando...">Registrar acesso de suporte</SubmitButton>
              </form>
            </section>
          )}
        </div>
      )}

      {/* Trilha de auditoria do inquilino (ações de operador) */}
      <section className="card card-pad mt-5" data-action="audit">
        <h2 className="mb-2 text-sm font-semibold">Histórico de operação</h2>
        {t.recent.length === 0 ? (
          <p className="text-sm text-muted">Nenhuma ação de operador registrada para este inquilino.</p>
        ) : (
          <ul className="stagger-cards space-y-2 text-xs">
            {t.recent.map((r) => (
              <li key={r.id} className="flex flex-wrap justify-between gap-2 border-b border-line pb-2 last:border-0 last:pb-0">
                <span className="text-ink">{r.detail}{r.reason ? ` Motivo: ${r.reason}` : ""}</span>
                <span className="text-faint">{fmtDateTime(r.createdAt)} · {r.operatorName}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="card card-pad">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{label}</div>
      <div className="mt-1 text-sm font-semibold text-ink">{value}</div>
    </div>
  );
}
