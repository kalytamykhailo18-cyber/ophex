import Link from "next/link";
import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinics, teams } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { canManageIntegrations } from "@/lib/integrations";
import { listChannels } from "@/lib/whatsapp/channels";
import { connectChannel, testChannel, disconnectChannel, setChannelRouting } from "@/lib/actions/whatsapp";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";

export const metadata = { title: "WhatsApp" };

const STATUS_LABEL: Record<string, string> = { not_connected: "Não conectado", pending: "Aguardando aprovação", connected: "Conectado", error: "Erro" };
const STATUS_BADGE: Record<string, string> = { not_connected: "badge-muted", pending: "badge-warn", connected: "badge-success", error: "badge-danger" };
const ERRORS: Record<string, string> = {
  dados: "Revise os campos: o rótulo precisa ter ao menos 2 caracteres.",
  rotulo: "Já existe um número com esse rótulo. Use outro.",
  live: "Para um número real (live), informe o phone_number_id e o token permanente.",
  clinica: "Clínica inválida.",
};
const fmt = (d: Date | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" }) : "—");

export default async function WhatsAppPage({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");
  const sp = await searchParams;

  const [channels, clinicList, teamList] = await Promise.all([
    listChannels(user),
    db.select({ id: clinics.id, name: clinics.name }).from(clinics).where(tenantFilter(user, clinics.companyId, clinics.id)).orderBy(asc(clinics.name)),
    db.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.companyId, user.companyId)).orderBy(asc(teams.name)),
  ]);

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="WhatsApp oficial" subtitle="Conecte um ou mais números da WhatsApp Cloud API (Meta). Cada número pode atender uma unidade ou setor.">
        <Link href="/configuracoes/whatsapp/modelos" className="btn btn-sm btn-outline">Modelos</Link>
        <Link href="/configuracoes/integracoes" className="btn btn-sm btn-ghost">Integrações</Link>
      </PageHeader>

      {sp.err ? <div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{ERRORS[sp.err] ?? "Não foi possível salvar."}</div> : null}
      {sp.ok ? <div className="mb-4 rounded-lg bg-success-50 p-3 text-sm text-success">Alteração salva.</div> : null}

      {/* Números conectados */}
      <div className="space-y-3" data-channels>
        {channels.length === 0 ? (
          <div className="card p-6 text-sm text-muted">Nenhum número conectado ainda. Conecte o primeiro no formulário abaixo.</div>
        ) : (
          channels.map((c) => (
            <div key={c.id} data-channel data-channel-id={c.id} className="card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-ink">{c.label}</h3>
                    <span data-status className={`badge ${STATUS_BADGE[c.status]}`}>{STATUS_LABEL[c.status]}</span>
                    <span className="badge badge-muted text-[10px]">{c.mode === "live" ? "número real" : "sandbox"}</span>
                  </div>
                  <p className="mt-0.5 text-xs text-muted">
                    {c.displayPhone ?? "sem número"}
                    {c.clinicId ? ` · ${clinicList.find((x) => x.id === c.clinicId)?.name ?? "clínica"}` : " · todas as clínicas"}
                  </p>
                  {c.statusDetail ? <p className="mt-1 text-[11px] text-faint">{c.statusDetail}</p> : null}
                  {c.connectedAt ? <p className="text-[11px] text-faint">Conectado em {fmt(c.connectedAt)}</p> : null}
                </div>
                <div className="flex shrink-0 gap-2">
                  <form action={testChannel}><input type="hidden" name="id" value={c.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Testando...">Testar</SubmitButton></form>
                  <ConfirmSubmitButton
                    action={disconnectChannel}
                    fields={{ id: c.id }}
                    triggerLabel="Desconectar"
                    triggerClassName="btn btn-sm btn-danger-ghost"
                    triggerProps={{ "data-disconnect": c.id }}
                    title="Desconectar este número?"
                    description={
                      <>
                        O número <strong>{c.label}</strong>
                        {c.displayPhone ? <> ({c.displayPhone})</> : null} deixa de
                        enviar e receber mensagens dos pacientes até ser reconectado.
                        As conversas já recebidas continuam no histórico.
                      </>
                    }
                    confirmLabel="Desconectar"
                    successMessage="Número desconectado."
                  />
                </div>
              </div>

              {/* Roteamento por número (§4.5): quem atende dentro/fora do horário */}
              <details className="mt-3 border-t border-black/5 pt-3" data-routing={c.id}>
                <summary className="cursor-pointer text-xs font-medium text-muted">Atendimento: quem responde neste número</summary>
                <form action={setChannelRouting} className="mt-2 grid gap-3 sm:grid-cols-2">
                  <input type="hidden" name="id" value={c.id} />
                  <label className="text-xs">Dentro do horário comercial
                    <select name="businessTeamId" defaultValue={c.businessTeamId ?? ""} data-business-team className="input input-sm mt-1 w-full">
                      <option value="">Fila geral (distribuição padrão)</option>
                      {teamList.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </label>
                  <label className="text-xs">Fora do horário
                    <select name="afterTeamId" defaultValue={c.afterTeamId ?? ""} data-after-team className="input input-sm mt-1 w-full">
                      <option value="">Fila geral (distribuição padrão)</option>
                      {teamList.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </label>
                  <div className="sm:col-span-2">
                    <SubmitButton className="btn btn-xs btn-primary" pendingLabel="Salvando...">Salvar atendimento</SubmitButton>
                    <span className="ml-2 text-[11px] text-faint">Atendimento humano agora; agente de IA/chatbot entra na Fase 3.</span>
                  </div>
                </form>
              </details>
            </div>
          ))
        )}
      </div>

      {/* Conectar um número */}
      <form action={connectChannel} className="card mt-5 space-y-3 p-5" data-connect-form>
        <h2 className="text-sm font-semibold text-ink">Conectar um número</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Rótulo
            <input name="label" required maxLength={60} placeholder="Ex.: Unidade Centro" className="input input-sm mt-1 w-full" />
          </label>
          <label className="text-sm">Modo
            <select name="mode" className="input input-sm mt-1 w-full">
              <option value="sandbox">Sandbox (teste no sistema)</option>
              <option value="live">Número real (Meta Cloud API)</option>
            </select>
          </label>
          {clinicList.length > 1 ? (
            <label className="text-sm">Clínica (opcional)
              <select name="clinicId" className="input input-sm mt-1 w-full">
                <option value="">Todas as clínicas</option>
                {clinicList.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
          ) : null}
          <label className="text-sm">Telefone de exibição
            <input name="displayPhone" maxLength={40} placeholder="+55 62 9...." className="input input-sm mt-1 w-full" />
          </label>
        </div>
        <details className="rounded-lg bg-surface-2 p-3 text-xs">
          <summary className="cursor-pointer font-medium text-muted">Credenciais do número real (Meta Cloud API)</summary>
          <div className="mt-2 grid gap-3 sm:grid-cols-3">
            <label>phone_number_id<input name="phoneNumberId" className="input input-sm mt-1 w-full" /></label>
            <label>WABA ID<input name="wabaId" className="input input-sm mt-1 w-full" /></label>
            <label>Token permanente<input name="token" type="password" autoComplete="off" className="input input-sm mt-1 w-full" /></label>
          </div>
          <p className="mt-2 text-faint">A Meta precisa aprovar o número e a conta comercial. No modo sandbox você testa todo o fluxo sem isso.</p>
        </details>
        <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Conectando...">Conectar número</SubmitButton>
      </form>
    </div>
  );
}
