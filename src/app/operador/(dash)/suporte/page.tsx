import Link from "next/link";
import { redirect } from "next/navigation";
import { requireOperator } from "@/lib/platform/auth";
import { canOp } from "@/lib/platform/rbac";
import { getOperationalStatus, searchTenants, getTenantSupportView, type Incident } from "@/lib/platform/support-server";
import { addSupportNote, openSupportAccessFromConsole } from "@/lib/platform/support-actions";
import { PLANS, subStatusLabel, subStatusBadge } from "@/lib/billing";
import { SubmitButton } from "@/components/ui/SubmitButton";

export const metadata = { title: "Suporte e operação — Ophex" };

type SP = { q?: string; tenant?: string; saved?: string; err?: string };

function fmtDateTime(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
}
function fmtDate(d: Date | null): string {
  if (!d) return "—";
  return d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "America/Sao_Paulo" });
}

const SAVED_MSG: Record<string, string> = {
  nota: "Nota de suporte registrada.",
  acesso: "Acesso de suporte registrado.",
};
const ERR_MSG: Record<string, string> = {
  nota: "Escreva a nota antes de registrar.",
  motivo: "Informe o motivo para registrar o acesso.",
};

const INCIDENT_BADGE: Record<Incident["kind"], string> = {
  integration: "badge-danger",
  invoice: "badge-danger",
  past_due: "badge-warn",
  suspended: "badge-danger",
  automation: "badge-warn",
};

export default async function SuportePage({ searchParams }: { searchParams: Promise<SP> }) {
  const op = await requireOperator();
  if (!canOp(op.role, "support.access")) redirect("/operador");
  const sp = await searchParams;

  const status = await getOperationalStatus();
  const q = (sp.q ?? "").trim();
  const results = q ? await searchTenants(q) : [];
  const tenant = sp.tenant ? await getTenantSupportView(sp.tenant) : null;

  return (
    <div className="stagger mx-auto max-w-5xl">
      <div className="mb-5">
        <h1 className="text-lg font-semibold text-ink">Suporte e operação</h1>
        <p className="text-sm text-muted">Console de apoio aos inquilinos e saúde da plataforma. Trabalha com metadados; qualquer acesso ao espaço de um inquilino exige motivo e fica auditado.</p>
      </div>

      {sp.saved && SAVED_MSG[sp.saved] && <div className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 p-3 text-sm text-success">{SAVED_MSG[sp.saved]}</div>}
      {sp.err && ERR_MSG[sp.err] && <div className="anim-field mb-4 rounded-lg border border-warn/30 bg-warn-50 p-3 text-sm text-warn">{ERR_MSG[sp.err]}</div>}

      {/* Saúde da plataforma */}
      <section className="card card-pad" data-ops-status>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Saúde da plataforma</h2>
          <span className={`badge ${status.healthy ? "badge-success" : "badge-warn"}`} data-ops-health={status.healthy ? "healthy" : "attention"}>
            {status.healthy ? "Operacional" : "Atenção"}
          </span>
        </div>
        <div className="stagger-cards mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
          <Metric label="Integrações com erro" value={status.counts.integrationErrors} />
          <Metric label="Pagamentos falhos" value={status.counts.failedInvoices} />
          <Metric label="Em atraso" value={status.counts.pastDue} />
          <Metric label="Suspensos" value={status.counts.suspended} />
          <Metric label="Automações falhas (7d)" value={status.counts.failedRuns} />
        </div>

        <h3 className="mb-2 mt-4 text-xs font-semibold uppercase tracking-wide text-faint">Incidentes recentes</h3>
        {status.incidents.length === 0 ? (
          <p className="text-sm text-muted" data-no-incidents>Nenhum incidente aberto. Tudo operando normalmente.</p>
        ) : (
          <ul className="space-y-2 text-sm" data-incidents>
            {status.incidents.map((inc, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-0 last:pb-0" data-incident={inc.kind}>
                <span className="flex items-center gap-2">
                  <span className={`badge ${INCIDENT_BADGE[inc.kind]}`}>{inc.label}</span>
                  <Link href={`/operador/suporte?tenant=${inc.companyId}`} className="link font-medium">{inc.companyName}</Link>
                  <span className="text-muted">{inc.detail}</span>
                </span>
                <span className="text-faint">{fmtDateTime(inc.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Busca de inquilino */}
      <section className="card card-pad mt-5" data-tenant-search>
        <h2 className="mb-2 text-sm font-semibold">Procurar inquilino</h2>
        <form method="get" className="flex flex-wrap items-center gap-2">
          {sp.tenant && <input type="hidden" name="tenant" value={sp.tenant} />}
          <input type="search" name="q" defaultValue={q} placeholder="Nome da clínica" className="input input-sm max-w-xs" aria-label="Buscar inquilino" />
          <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Buscando...">Buscar</SubmitButton>
        </form>
        {q && (
          results.length === 0 ? (
            <p className="mt-3 text-sm text-muted" data-no-results>Nenhum inquilino encontrado para “{q}”.</p>
          ) : (
            <ul className="anim-field mt-3 divide-y divide-line text-sm" data-results>
              {results.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2" data-result={r.id}>
                  <Link href={`/operador/suporte?tenant=${r.id}`} className="link font-medium">{r.name}</Link>
                  <span className="flex items-center gap-2 text-xs">
                    <span className="text-muted">{r.plan ? PLANS[r.plan].name : "Sem plano"}</span>
                    <span className={`badge ${subStatusBadge[r.status] ?? "badge-muted"}`}>{subStatusLabel[r.status] ?? r.status}</span>
                  </span>
                </li>
              ))}
            </ul>
          )
        )}
      </section>

      {/* Inquilino selecionado */}
      {tenant && (
        <section className="anim-field card card-pad mt-5" data-tenant-view>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-ink" data-tenant-name>{tenant.name}</h2>
              <p className="text-xs text-faint">
                {tenant.plan ? PLANS[tenant.plan].name : "Sem plano"} · {tenant.users} usuário(s) · criada em {fmtDate(tenant.createdAt)} · última atividade {fmtDate(tenant.lastActiveAt)}
              </p>
            </div>
            <span className={`badge ${subStatusBadge[tenant.status] ?? "badge-muted"}`} data-tenant-status={tenant.status}>{subStatusLabel[tenant.status] ?? tenant.status}</span>
          </div>

          {/* Problemas recentes do inquilino */}
          <div className="mt-4">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Problemas recentes</h3>
            {tenant.issues.length === 0 ? (
              <p className="text-sm text-muted" data-no-issues>Sem problemas abertos para este inquilino.</p>
            ) : (
              <ul className="space-y-2 text-sm" data-issues>
                {tenant.issues.map((inc, i) => (
                  <li key={i} className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2 last:border-0 last:pb-0" data-issue={inc.kind}>
                    <span className="flex items-center gap-2">
                      <span className={`badge ${INCIDENT_BADGE[inc.kind]}`}>{inc.label}</span>
                      <span className="text-muted">{inc.detail}</span>
                    </span>
                    <span className="text-faint">{fmtDateTime(inc.at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Acesso de suporte com motivo */}
          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <form action={openSupportAccessFromConsole} className="space-y-2" data-access-form>
              <h3 className="text-sm font-semibold">Abrir acesso de suporte</h3>
              <p className="text-xs text-muted">Exige um motivo, fica registrado e auditado. Não expõe conteúdo de prontuários.</p>
              <input type="hidden" name="id" value={tenant.id} />
              <textarea name="reason" rows={2} placeholder="Motivo do acesso" className="textarea w-full" aria-label="Motivo do acesso" />
              <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Registrando...">Registrar acesso</SubmitButton>
            </form>

            <form action={addSupportNote} className="space-y-2" data-note-form>
              <h3 className="text-sm font-semibold">Nota de suporte</h3>
              <p className="text-xs text-muted">O que foi feito, combinados e próximos passos. Metadados do atendimento, não conteúdo clínico.</p>
              <input type="hidden" name="id" value={tenant.id} />
              <textarea name="body" rows={2} placeholder="Escreva a nota" className="textarea w-full" aria-label="Nota de suporte" />
              <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar nota</SubmitButton>
            </form>
          </div>

          {/* Histórico de suporte */}
          <div className="mt-5">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Histórico de suporte</h3>
            {tenant.history.length === 0 ? (
              <p className="text-sm text-muted" data-no-history>Nenhum registro de suporte para este inquilino.</p>
            ) : (
              <ul className="space-y-2 text-xs" data-history>
                {tenant.history.map((h) => (
                  <li key={h.id} className="flex flex-wrap justify-between gap-2 border-b border-line pb-2 last:border-0 last:pb-0" data-history-kind={h.kind}>
                    <span className="text-ink">
                      <span className={`badge ${h.kind === "note" ? "badge-info" : "badge-muted"} mr-2`}>{h.kind === "note" ? "Nota" : "Acesso"}</span>
                      {h.kind === "note" ? h.text : h.text}{h.reason ? ` Motivo: ${h.reason}` : ""}
                    </span>
                    <span className="text-faint">{fmtDateTime(h.createdAt)} · {h.operatorName}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="card card-pad">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{label}</div>
      <div className={`mt-1 text-lg font-semibold ${value > 0 ? "text-ink" : "text-faint"}`}>{value}</div>
    </div>
  );
}
