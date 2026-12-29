import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq, sql } from "drizzle-orm";
import PageHeader from "@/components/PageHeader";
import { db } from "@/db";
import { metaCapiEvents, patients, integrations } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { canManageIntegrations } from "@/lib/integrations";

export const metadata = { title: "Conversões (Meta)" };

const EVENT_LABEL: Record<string, string> = { Lead: "Lead (contato novo)", Schedule: "Agendamento", Purchase: "Pagamento" };
const STATUS_LABEL: Record<string, string> = { sent: "Enviado", skipped: "Não enviado", queued: "Na fila", failed: "Falha" };
const STATUS_BADGE: Record<string, string> = { sent: "badge-success", skipped: "badge-muted", queued: "badge-warn", failed: "badge-danger" };
const brl = (c: number | null) => (c == null ? "—" : (c / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));

export default async function ConversoesPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  if (!canManageIntegrations(user.role)) redirect("/sem-permissao");

  const conn = await db
    .select({ status: integrations.status })
    .from(integrations)
    .where(and(eq(integrations.companyId, user.companyId), eq(integrations.key, "meta_capi")))
    .limit(1);
  const connected = conn[0]?.status === "connected";

  // Resumo em SQL sobre TODOS os eventos (a lista abaixo é limitada a 100).
  const [agg] = await db
    .select({
      total: sql<number>`count(*)::int`,
      sent: sql<number>`count(*) filter (where ${metaCapiEvents.status} = 'sent')::int`,
      failed: sql<number>`count(*) filter (where ${metaCapiEvents.status} = 'failed')::int`,
      skipped: sql<number>`count(*) filter (where ${metaCapiEvents.status} = 'skipped')::int`,
      purchaseValue: sql<number>`coalesce(sum(${metaCapiEvents.valueCents}) filter (where ${metaCapiEvents.status} = 'sent' and ${metaCapiEvents.eventName} = 'Purchase'), 0)::int`,
    })
    .from(metaCapiEvents)
    .where(eq(metaCapiEvents.companyId, user.companyId));
  const sentCount = agg?.sent ?? 0;
  const failedCount = agg?.failed ?? 0;
  const skippedCount = agg?.skipped ?? 0;
  const purchaseValue = agg?.purchaseValue ?? 0;
  const hasEvents = (agg?.total ?? 0) > 0;

  const rows = await db
    .select({
      id: metaCapiEvents.id,
      eventName: metaCapiEvents.eventName,
      status: metaCapiEvents.status,
      valueCents: metaCapiEvents.valueCents,
      skipReason: metaCapiEvents.skipReason,
      createdAt: metaCapiEvents.createdAt,
      patientName: patients.name,
    })
    .from(metaCapiEvents)
    .leftJoin(patients, eq(metaCapiEvents.patientId, patients.id))
    .where(eq(metaCapiEvents.companyId, user.companyId))
    .orderBy(desc(metaCapiEvents.createdAt))
    .limit(100);

  return (
    <div className="stagger">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Conversões enviadas à Meta" subtitle="Eventos de atribuição de anúncios (Conversions API)." />

      <div className="mb-4 rounded-lg bg-surface-2 p-3 text-sm text-muted" data-capi-connected={connected ? "yes" : "no"}>
        {connected
          ? "A Meta Conversions API está conectada. Lead, Agendamento e Pagamento são enviados conforme acontecem, respeitando o consentimento do contato (contatos que retiraram o consentimento não são enviados)."
          : "A Meta Conversions API ainda não está conectada. Conecte em Canais e integrações para começar a enviar eventos de conversão."}
        <Link href="/configuracoes/integracoes#meta_capi" className="ml-2 link-inherit">Ir para integrações</Link>
      </div>

      {failedCount > 0 && (
        <div className="mb-4 rounded-lg border border-danger/30 bg-danger-50 p-3 text-sm text-danger" data-capi-failed-alert>
          <strong>{failedCount} evento{failedCount === 1 ? "" : "s"} não {failedCount === 1 ? "chegou" : "chegaram"} à Meta.</strong>{" "}
          A atribuição desses eventos foi perdida, o que pode prejudicar a otimização dos seus anúncios. Verifique a conexão em{" "}
          <Link href="/configuracoes/integracoes#meta_capi" className="link-inherit">integrações</Link>; eventos novos voltam a ser enviados quando a conexão estiver saudável.
        </div>
      )}

      {hasEvents && (
        <div className="stagger-cards mb-4 grid gap-3 sm:grid-cols-4" data-capi-summary>
          <div className="card card-pad"><p className="text-xs text-faint">Enviados</p><p className="text-xl font-semibold text-ink" data-capi-sum-sent>{sentCount}</p></div>
          <div className="card card-pad"><p className="text-xs text-faint">Falhas</p><p className={`text-xl font-semibold ${failedCount > 0 ? "text-danger" : "text-ink"}`} data-capi-sum-failed>{failedCount}</p></div>
          <div className="card card-pad"><p className="text-xs text-faint">Não enviados</p><p className="text-xl font-semibold text-ink" data-capi-sum-skipped>{skippedCount}</p></div>
          <div className="card card-pad"><p className="text-xs text-faint">Valor atribuído</p><p className="text-xl font-semibold text-ink" data-capi-sum-value>{brl(purchaseValue)}</p></div>
        </div>
      )}

      {rows.length === 0 ? (
        <div className="empty"><p className="text-sm font-medium text-ink">Nenhum evento ainda</p><p className="text-xs text-muted">Os eventos de conversão aparecem aqui conforme acontecem.</p></div>
      ) : (
        <>
        {/* Mobile: cartões (evita a tabela de 5 colunas rolando no celular) */}
        <ul className="space-y-2 md:hidden">
          {rows.map((r) => (
            <li key={r.id} className="card p-3" data-capi-event={r.eventName} data-capi-status={r.status}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-ink">{EVENT_LABEL[r.eventName] ?? r.eventName}</p>
                  <p className="mt-0.5 text-xs text-faint">{r.patientName ?? "—"}{r.eventName === "Purchase" ? ` · ${brl(r.valueCents)}` : ""}</p>
                </div>
                <span className={`badge ${STATUS_BADGE[r.status] ?? "badge-muted"} shrink-0 text-[10px]`}>{STATUS_LABEL[r.status] ?? r.status}</span>
              </div>
              {r.skipReason ? <p className="mt-1 text-[11px] text-faint">{r.skipReason}</p> : null}
              <p className="mt-1 text-[11px] text-faint">{new Date(r.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })}</p>
            </li>
          ))}
        </ul>
        <div className="card hidden overflow-x-auto md:block">
          <table className="w-full text-sm" data-capi-events>
            <thead className="bg-surface-2 text-left text-xs text-muted">
              <tr><th className="p-3">Evento</th><th className="p-3">Contato</th><th className="p-3">Valor</th><th className="p-3">Situação</th><th className="p-3">Quando</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} data-capi-event={r.eventName} data-capi-status={r.status} className="border-t border-line">
                  <td className="p-3 font-medium text-ink">{EVENT_LABEL[r.eventName] ?? r.eventName}</td>
                  <td className="p-3 text-muted">{r.patientName ?? "—"}</td>
                  <td className="p-3 text-muted">{r.eventName === "Purchase" ? brl(r.valueCents) : "—"}</td>
                  <td className="p-3">
                    <span className={`badge ${STATUS_BADGE[r.status] ?? "badge-muted"} text-[10px]`}>{STATUS_LABEL[r.status] ?? r.status}</span>
                    {r.skipReason ? <span className="ml-2 text-[11px] text-faint">{r.skipReason}</span> : null}
                  </td>
                  <td className="p-3 text-faint">{new Date(r.createdAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length === 100 ? (
          <p className="mt-2 text-xs text-faint" data-capi-capped>Mostrando os 100 eventos mais recentes. O resumo acima considera todos os eventos.</p>
        ) : null}
        </>
      )}
    </div>
  );
}
