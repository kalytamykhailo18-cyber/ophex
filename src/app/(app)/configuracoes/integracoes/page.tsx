import Link from "next/link";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { PasswordInput } from "@/components/ui/PasswordInput";
import { requireUser, requireCap } from "@/lib/guard";
import { hasCap } from "@/lib/rbac";
import { PlanUpgradeLink } from "@/components/PlanUpgradeLink";
import { listIntegrations, type IntegrationView } from "@/lib/integrations-server";
import { STATUS_LABEL, STATUS_BADGE, canManageIntegrations } from "@/lib/integrations";
import { isFeatureKey, FEATURE_LABEL, minPlanForFeature, PLANS } from "@/lib/billing";
import { redirect } from "next/navigation";
import { connectIntegration, testIntegration, reauthIntegration, disconnectIntegration } from "@/lib/actions/integrations";

export const metadata = { title: "Canais e integrações" };

const fmt = (d: Date | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");

type SP = { ok?: string; err?: string; tested?: string; off?: string; bloqueado?: string };

export default async function IntegrationsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");
  const sp = await searchParams;
  const canUpgrade = hasCap(user.capabilities, "billing.manage");

  const list = await listIntegrations(user);
  const categories = [...new Set(list.map((i) => i.category))];

  const Card = ({ it }: { it: IntegrationView }) => (
    <div id={it.key} data-integration={it.key} className="card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold">{it.name}</h3>
            <span data-status className={`badge ${STATUS_BADGE[it.status]}`}>{STATUS_LABEL[it.status]}</span>
          </div>
          <p className="mt-0.5 text-xs text-muted">{it.desc}</p>
        </div>
        {it.key === "whatsapp" ? (
          <Link href="/configuracoes/whatsapp" className="btn btn-xs btn-outline shrink-0">Gerenciar números</Link>
        ) : it.key === "meta_capi" ? (
          <Link href="/configuracoes/conversoes" className="btn btn-xs btn-outline shrink-0">Ver conversões</Link>
        ) : null}
      </div>

      {it.statusDetail ? <p className={`mt-2 rounded-lg p-2 text-xs ${it.status === "error" ? "bg-danger-50 text-danger" : it.status === "pending" ? "bg-warn-50 text-warn" : "bg-surface-2 text-muted"}`}>{it.statusDetail}</p> : null}

      {/* O que a clínica fornece */}
      <div className="mt-3 text-xs">
        <p className="font-medium text-faint">Para conectar, você precisa de:</p>
        <ul className="mt-1 list-inside list-disc text-muted">
          {it.provides.map((p) => <li key={p}>{p}</li>)}
        </ul>
      </div>

      {it.status === "connected" && it.credentialLast4 ? (
        <p className="mt-2 text-xs text-faint">Credencial terminada em •••• {it.credentialLast4} · conectado em {fmt(it.connectedAt)}{it.lastTestedAt ? ` · testado em ${fmt(it.lastTestedAt)}` : ""}</p>
      ) : null}

      {/* Ações por estado */}
      <div className="mt-3 space-y-2 border-t border-line pt-3">
        {(it.status === "not_connected") && (
          it.locked ? (
            <div className="rounded-lg bg-warn-50 p-2 text-xs text-warn" data-integration-locked={it.key}>
              Disponível no plano <strong>{it.requiredPlanName}</strong>. <PlanUpgradeLink canUpgrade={canUpgrade} className="rounded font-semibold underline transition-all hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current">Ver planos</PlanUpgradeLink> para liberar e conectar — assim você não digita a credencial à toa.
            </div>
          ) : (
            <form action={connectIntegration} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="key" value={it.key} />
              <label className="text-xs">{it.credentialLabel}
                <PasswordInput name="credential" required autoComplete="off" placeholder="cole aqui — não será exibida depois" className="input input-sm w-full" wrapperClassName="ml-1 inline-block w-64 align-middle" />
              </label>
              <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Conectando...">Conectar</SubmitButton>
            </form>
          )
        )}

        {(it.status === "pending") && (
          <div className="flex flex-wrap items-center gap-2">
            <form action={testIntegration}><input type="hidden" name="key" value={it.key} /><SubmitButton className="btn btn-xs btn-outline" pendingLabel="Testando...">Testar conexão</SubmitButton></form>
            <ReauthDetails it={it} />
            <DisconnectButton it={it} />
          </div>
        )}

        {(it.status === "connected") && (
          <div className="flex flex-wrap items-center gap-2">
            <form action={testIntegration}><input type="hidden" name="key" value={it.key} /><SubmitButton className="btn btn-xs btn-outline" pendingLabel="Testando...">Testar conexão</SubmitButton></form>
            <ReauthDetails it={it} />
            <DisconnectButton it={it} />
          </div>
        )}

        {(it.status === "error") && (
          <div className="space-y-2">
            <form action={reauthIntegration} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="key" value={it.key} />
              <label className="text-xs">Nova {it.credentialLabel}
                <PasswordInput name="credential" required autoComplete="off" placeholder="cole a nova credencial" className="input input-sm w-full" wrapperClassName="ml-1 inline-block w-64 align-middle" />
              </label>
              <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Reautenticando...">Reautenticar</SubmitButton>
            </form>
            <DisconnectButton it={it} />
          </div>
        )}
      </div>

      {/* Dependências */}
      <p className="mt-3 text-[11px] text-faint">Depende desta conexão: {it.dependents.join(", ")}.</p>
    </div>
  );

  return (
    <div className="stagger mx-auto max-w-4xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Canais e integrações" subtitle="Conecte as plataformas externas. O estado de cada uma é honesto: o que falta você fornecer e o que aguarda aprovação da plataforma." />

      {sp.ok && <div className="anim-field mb-4 rounded-lg bg-success-50 p-3 text-sm text-success">Integração atualizada.</div>}
      {sp.off && <div className="anim-field mb-4 rounded-lg bg-surface-2 p-3 text-sm text-muted">Integração desconectada.</div>}
      {sp.tested && <div className="anim-field mb-4 rounded-lg bg-surface-2 p-3 text-sm text-muted">Teste de conexão registrado.</div>}
      {sp.err && <div className="anim-field mb-4 rounded-lg bg-danger-50 p-3 text-sm text-danger">Informe a credencial para conectar esta integração.</div>}
      {sp.bloqueado && isFeatureKey(sp.bloqueado) && (
        <div className="anim-field mb-4 rounded-lg bg-warn-50 p-3 text-sm text-warn" data-feature-blocked={sp.bloqueado}>
          {FEATURE_LABEL[sp.bloqueado]} faz parte do plano {PLANS[minPlanForFeature(sp.bloqueado)].name}.{" "}
          <PlanUpgradeLink canUpgrade={canUpgrade} className="rounded font-semibold underline transition-all hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current">Ver planos</PlanUpgradeLink> para liberar.
        </div>
      )}

      <div className="rounded-lg bg-surface-2 p-3 text-xs text-muted">As credenciais são guardadas de forma protegida e nunca são exibidas de volta. Para trocar, basta enviar uma nova.</div>

      {categories.map((cat) => (
        <section key={cat} className="mt-5" aria-labelledby={`intg-${cat}-h`}>
          <h2 id={`intg-${cat}-h`} className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">{cat}</h2>
          <div className="stagger-cards grid gap-3 sm:grid-cols-2">
            {list.filter((i) => i.category === cat).map((it) => <Card key={it.key} it={it} />)}
          </div>
        </section>
      ))}
    </div>
  );
}

// Trocar a credencial de uma integração já conectada/pendente sem precisar
// desconectar primeiro — cumpre a promessa do aviso ("basta enviar uma nova").
// reauthIntegration aceita qualquer estado != not_connected (WHERE no servidor).
function ReauthDetails({ it }: { it: IntegrationView }) {
  return (
    <details className="inline-block" data-reauth={it.key}>
      <summary className="btn btn-xs btn-outline cursor-pointer list-none">Trocar credencial</summary>
      <form action={reauthIntegration} className="anim-field mt-2 flex flex-wrap items-end gap-2 rounded-lg border border-line bg-surface-2 p-2">
        <input type="hidden" name="key" value={it.key} />
        <label className="text-xs">Nova {it.credentialLabel}
          <PasswordInput name="credential" required autoComplete="off" placeholder="cole a nova credencial" className="input input-sm w-full" wrapperClassName="ml-1 inline-block w-56 align-middle" />
        </label>
        <SubmitButton className="btn btn-xs btn-primary" pendingLabel="Salvando...">Salvar</SubmitButton>
      </form>
    </details>
  );
}

// Desconectar em dois passos: revela o aviso do que para de funcionar antes de confirmar.
function DisconnectButton({ it }: { it: IntegrationView }) {
  return (
    <details className="inline-block">
      <summary className="btn btn-xs btn-danger-ghost cursor-pointer list-none">Desconectar</summary>
      <div className="anim-field mt-2 rounded-lg border border-danger/30 bg-danger-50 p-2 text-xs text-danger">
        Ao desconectar, param de funcionar: {it.dependents.join(", ")}.
        <form action={disconnectIntegration} className="mt-2">
          <input type="hidden" name="key" value={it.key} />
          <SubmitButton className="btn btn-xs btn-danger-ghost" pendingLabel="Desconectando...">Confirmar desconexão</SubmitButton>
        </form>
      </div>
    </details>
  );
}
