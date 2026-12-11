import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { db } from "@/db";
import { integrations } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { canManageIntegrations } from "@/lib/integrations";
import { redirect } from "next/navigation";
import PageHeader from "@/components/PageHeader";
import { connectAsaas, setAsaasMode, testAsaasConnection, disconnectAsaas } from "@/lib/actions/asaas";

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
    <div>
      <PageHeader
        title="Pagamentos (Asaas)"
        subtitle="Conecte a conta Asaas da clínica para cobrar pacientes por Pix, boleto e cartão. Teste tudo em sandbox antes de ir para produção."
      />

      {sp.err === "nokey" ? <p className="mb-3 text-sm text-danger">Informe a chave de API para o modo produção (live).</p> : null}
      {sp.ok === "connect" ? <p className="mb-3 text-sm text-success">Conta Asaas conectada.</p> : null}
      {sp.tested === "ok" ? <p className="mb-3 text-sm text-success">Conexão testada com sucesso.</p> : null}
      {sp.err === "test" ? <p className="mb-3 text-sm text-danger">O teste de conexão falhou. Veja o detalhe no status.</p> : null}

      <div className="card p-4" data-asaas>
        <div className="flex items-center justify-between">
          <div>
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
              <form action={testAsaasConnection}><button type="submit" className="btn btn-sm btn-outline" data-asaas-test>Testar</button></form>
              <form action={disconnectAsaas}><button type="submit" className="btn btn-sm btn-danger-ghost" data-asaas-disconnect>Desconectar</button></form>
            </div>
          ) : null}
        </div>

        {connected ? (
          <form action={setAsaasMode} className="mt-3 flex items-center gap-2 border-t border-black/5 pt-3" data-asaas-mode-form>
            <label className="text-xs text-muted">Ambiente</label>
            <select name="mode" defaultValue={mode} className="input input-sm w-auto">
              <option value="sandbox">Sandbox (teste no sistema)</option>
              <option value="live">Produção (API real do Asaas)</option>
            </select>
            <button type="submit" className="btn btn-sm btn-outline">Aplicar</button>
          </form>
        ) : null}

        {webhookUrl ? (
          <div className="mt-3 border-t border-black/5 pt-3" data-asaas-webhook>
            <label className="text-xs font-medium text-muted">URL do webhook (registre no painel do Asaas)</label>
            <p className="mt-1 break-all rounded bg-black/5 px-2 py-1 font-mono text-[11px] text-ink" data-asaas-webhook-url>{webhookUrl}</p>
            <p className="mt-1 text-[11px] text-faint">O Asaas chama esta URL quando uma cobrança é paga, estornada ou vence. É o pagamento confirmado aqui que libera a consulta — nunca um clique antecipado.</p>
          </div>
        ) : null}
      </div>

      {/* Conectar / reconectar */}
      <form action={connectAsaas} className="card mt-5 space-y-3 p-5" data-asaas-connect-form>
        <h2 className="text-sm font-semibold text-ink">{connected ? "Reconectar" : "Conectar a conta Asaas"}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs text-muted">
            Ambiente
            <select name="mode" defaultValue={mode} className="input input-sm mt-1 w-full">
              <option value="sandbox">Sandbox (teste no sistema)</option>
              <option value="live">Produção (API real do Asaas)</option>
            </select>
          </label>
          <label className="block text-xs text-muted">
            Chave de API do Asaas
            <input name="credential" type="password" autoComplete="off" placeholder="obrigatória no modo produção" className="input input-sm mt-1 w-full" />
          </label>
        </div>
        <p className="text-[11px] text-faint">No sandbox você testa cobranças, links e confirmação de pagamento sem uma conta real. A chave fica guardada de forma segura (somente os 4 últimos caracteres aparecem).</p>
        <button type="submit" className="btn btn-sm btn-primary" data-asaas-connect>{connected ? "Salvar" : "Conectar"}</button>
      </form>
    </div>
  );
}
