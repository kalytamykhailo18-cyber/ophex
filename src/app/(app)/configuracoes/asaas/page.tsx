import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { canManageIntegrations } from "@/lib/integrations";
import { redirect } from "next/navigation";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmFormButton from "@/components/ui/ConfirmFormButton";
import { connectAsaas, testAsaasConnection, disconnectAsaas } from "@/lib/actions/asaas";
import AsaasModeForm from "@/components/configuracoes/AsaasModeForm";
import AsaasConnectForm from "@/components/configuracoes/AsaasConnectForm";
import CopyLinkButton from "@/components/ui/CopyLinkButton";

export const metadata = { title: "Asaas" };

const STATUS_LABEL: Record<string, string> = {
  not_connected: "Não conectado",
  pending: "Aguardando",
  connected: "Conectado",
  error: "Com erro",
};
const STATUS_BADGE: Record<string, string> = {
  not_connected: "badge-muted",
  pending: "badge-info",
  connected: "badge-success",
  error: "badge-danger",
};

type SP = { ok?: string; err?: string; tested?: string; off?: string };

export default async function AsaasPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");
  const sp = await searchParams;

  const [row] = await db
    .select()
    .from(integrations)
    .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, "asaas")))
    .limit(1);
  const connected = !!row && row.status !== "not_connected";
  const mode = row?.mode ?? "sandbox";

  // URL do webhook que a clínica registra no Asaas (o token identifica o inquilino).
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "";
  const proto = h.get("x-forwarded-proto") ?? "https";
  const webhookUrl = connected && row?.webhookToken && host ? `${proto}://${host}/api/webhooks/asaas/${row.webhookToken}` : null;

  return (
    <div className="stagger">
      <PageHeader
        backHref="/configuracoes"
        backLabel="Administração"
        title="Pagamentos (Asaas)"
        subtitle="Conecte a conta Asaas da clínica para cobrar pacientes por Pix, boleto e cartão. Teste tudo em sandbox antes de ir para produção."
      />

      {sp.err === "nokey" ? <p className="anim-field mb-3 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">Informe a chave de API para o modo produção (live).</p> : null}
      {sp.ok === "connect" ? <p className="anim-field mb-3 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success">Conta Asaas conectada.</p> : null}
      {sp.tested === "ok" ? <p className="anim-field mb-3 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success">Conexão testada com sucesso.</p> : null}
      {sp.err === "test" ? <p className="anim-field mb-3 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">O teste de conexão falhou. Veja o detalhe no status.</p> : null}

      <div className="card p-4" data-asaas>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-ink">Conta Asaas</h2>
            <div className="mt-1 flex items-center gap-2">
              <span data-asaas-status className={`badge ${STATUS_BADGE[row?.status ?? "not_connected"]}`}>{STATUS_LABEL[row?.status ?? "not_connected"]}</span>
              <span data-asaas-mode className="badge badge-muted text-[10px]">{mode === "live" ? "produção (live)" : "sandbox"}</span>
              {row?.credentialLast4 ? <span className="text-[11px] text-faint">chave •••{row.credentialLast4}</span> : null}
            </div>
            {row?.statusDetail ? <p className="mt-1 text-[11px] text-faint" data-asaas-detail>{row.statusDetail}</p> : null}
          </div>
          {connected ? (
            <div className="flex gap-2">
              <form action={testAsaasConnection}><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Testando..." data-asaas-test>Testar</SubmitButton></form>
              <ConfirmFormButton
                action={disconnectAsaas}
                fields={{}}
                triggerLabel="Desconectar"
                triggerClassName="btn btn-sm btn-danger-ghost"
                triggerProps={{ "data-asaas-disconnect": "" }}
                title="Desconectar a conta Asaas?"
                description={
                  <>
                    O sistema deixa de gerar cobranças, links de pagamento e
                    assinaturas, e para de receber confirmações de pagamento até
                    a conta ser reconectada. As cobranças já criadas continuam
                    válidas no Asaas. A chave de API salva será removida e
                    precisará ser informada de novo para reconectar.
                  </>
                }
                confirmLabel="Desconectar"
              />
            </div>
          ) : null}
        </div>

        {connected ? (
          <AsaasModeForm currentMode={mode === "live" ? "live" : "sandbox"} />
        ) : null}

        {webhookUrl ? (
          <div className="mt-3 border-t border-line pt-3" data-asaas-webhook>
            <label className="text-xs font-medium text-muted">URL do webhook (registre no painel do Asaas)</label>
            <div className="mt-1 flex items-start gap-2">
              <p className="min-w-0 flex-1 break-all rounded bg-surface-2 px-2 py-1 font-mono text-[11px] text-ink" data-asaas-webhook-url>{webhookUrl}</p>
              <CopyLinkButton value={webhookUrl} label="Copiar" copiedLabel="Copiado!" className="btn btn-xs btn-outline shrink-0" />
            </div>
            <p className="mt-1 text-[11px] text-faint">O Asaas chama esta URL quando uma cobrança é paga, estornada ou vence. É o pagamento confirmado aqui que libera a consulta — nunca um clique antecipado.</p>
          </div>
        ) : null}
      </div>

      {/* Conectar / reconectar (ambiente reativo: a chave vira obrigatória no live) */}
      <AsaasConnectForm action={connectAsaas} connected={connected} defaultMode={mode === "live" ? "live" : "sandbox"} />
    </div>
  );
}
