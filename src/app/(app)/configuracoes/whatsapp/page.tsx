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
import WhatsAppConnectForm from "@/components/configuracoes/WhatsAppConnectForm";

export const metadata = { title: "WhatsApp" };

const STATUS_LABEL: Record<string, string> = { not_connected: "Não conectado", pending: "Aguardando aprovação", connected: "Conectado", error: "Erro" };
const STATUS_BADGE: Record<string, string> = { not_connected: "badge-muted", pending: "badge-warn", connected: "badge-success", error: "badge-danger" };
const ERRORS: Record<string, string> = {
  dados: "Revise os campos: o rótulo precisa ter ao menos 2 caracteres.",
  rotulo: "Já existe um número com esse rótulo. Use outro.",
  live: "Para um número real (live), informe o phone_number_id e o token permanente.",
  clinica: "Clínica inválida.",
};
const fmt = (d: Date | null) => (d ? new Date(d).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }) : "—");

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
    <div className="stagger mx-auto max-w-4xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="WhatsApp oficial" subtitle="Conecte um ou mais números da WhatsApp Cloud API (Meta). Cada número pode atender uma unidade ou setor.">
        <Link href="/configuracoes/whatsapp/modelos" className="btn btn-sm btn-outline">Modelos</Link>
        <Link href="/configuracoes/integracoes" className="btn btn-sm btn-ghost">Integrações</Link>
      </PageHeader>

      {sp.err ? <div className="anim-field mb-4 rounded-lg bg-danger-50 p-3 text-sm text-danger">{ERRORS[sp.err] ?? "Não foi possível salvar."}</div> : null}
      {sp.ok ? <div className="anim-field mb-4 rounded-lg bg-success-50 p-3 text-sm text-success">Alteração salva.</div> : null}

      {/* Números conectados */}
      <div className="stagger-cards space-y-3" data-channels>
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
              <details className="mt-3 border-t border-line pt-3" data-routing={c.id}>
                <summary className="link w-fit cursor-pointer text-xs">Atendimento: quem responde neste número</summary>
                <form action={setChannelRouting} className="anim-field mt-2 grid gap-3 sm:grid-cols-2">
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
                    <span className="ml-2 text-[11px] text-faint">Define a equipe humana por horário. Para um agente de IA neste número, use <Link href="/ia/canais" className="link-inherit">Canais e cobertura</Link>.</span>
                  </div>
                </form>
              </details>
            </div>
          ))
        )}
      </div>

      {/* Conectar um número (formulário reativo: credenciais da Meta aparecem
          obrigatórias quando o modo é "número real") */}
      <WhatsAppConnectForm action={connectChannel} clinics={clinicList} />
    </div>
  );
}
