import Link from "next/link";
import { notFound } from "next/navigation";
import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, campaignRecipients, patients, segments, whatsappTemplates } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { cancelCampaign } from "@/lib/actions/campaigns";
import { timeAgo } from "@/lib/format";
import PageHeader from "@/components/PageHeader";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import LinkPending from "@/components/ui/LinkPending";

export const metadata = { title: "Campanha" };

const STATUS_LABEL: Record<string, string> = {
  draft: "Rascunho",
  scheduled: "Agendada",
  sending: "Enviando",
  sent: "Concluída",
  canceled: "Cancelada",
};
const REC_LABEL: Record<string, string> = {
  queued: "Na fila",
  sent: "Enviada",
  delivered: "Entregue",
  failed: "Falhou",
  skipped: "Ignorada",
  replied: "Respondeu",
};
const CHANNEL_LABEL: Record<string, string> = { whatsapp: "WhatsApp", email: "E-mail" };

const PAGE_SIZE = 50;
// Grupos de status que as tiles resumem — cada tile filtra a lista por este conjunto.
const GROUPS: Record<string, string[]> = {
  sent: ["sent", "delivered"],
  replied: ["replied"],
  skipped: ["skipped", "failed"],
};

export default async function CampaignDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ g?: string; pg?: string }>;
}) {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  const { id } = await params;
  const { g: gP, pg: pgP } = await searchParams;

  const [c] = await db
    .select()
    .from(campaigns)
    .where(and(eq(campaigns.id, id), eq(campaigns.companyId, user.companyId)))
    .limit(1);
  if (!c) notFound();

  const segName = c.segmentId ? (await db.select({ name: segments.name }).from(segments).where(eq(segments.id, c.segmentId)).limit(1))[0]?.name : null;
  const tplName = c.templateId ? (await db.select({ name: whatsappTemplates.name }).from(whatsappTemplates).where(eq(whatsappTemplates.id, c.templateId)).limit(1))[0]?.name : null;

  const statRows = await db
    .select({ status: campaignRecipients.status, n: sql<number>`count(*)::int` })
    .from(campaignRecipients)
    .where(eq(campaignRecipients.campaignId, c.id))
    .groupBy(campaignRecipients.status);
  const stats = new Map<string, number>(statRows.map((r) => [r.status as string, r.n]));
  const total = statRows.reduce((a, r) => a + r.n, 0);

  const group = gP && GROUPS[gP] ? gP : undefined;
  const statusConds: SQL[] = [eq(campaignRecipients.campaignId, c.id)];
  if (group) statusConds.push(inArray(campaignRecipients.status, GROUPS[group] as ("sent" | "delivered" | "replied" | "skipped" | "failed")[]));
  const recipWhere = and(...statusConds);

  const [{ n: matchCount } = { n: 0 }] = await db
    .select({ n: count() })
    .from(campaignRecipients)
    .where(recipWhere);
  const pageCount = Math.max(1, Math.ceil(matchCount / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(pgP) || 1), pageCount);

  const recips = await db
    .select({
      id: campaignRecipients.id,
      status: campaignRecipients.status,
      skipReason: campaignRecipients.skipReason,
      repliedAt: campaignRecipients.repliedAt,
      name: patients.name,
      patientId: campaignRecipients.patientId,
    })
    .from(campaignRecipients)
    .innerJoin(patients, eq(campaignRecipients.patientId, patients.id))
    .where(recipWhere)
    .orderBy(desc(campaignRecipients.sentAt))
    .limit(PAGE_SIZE)
    .offset((page - 1) * PAGE_SIZE);

  const tile = (k: string) => stats.get(k) ?? 0;
  const qs = (patch: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    const merged: Record<string, string | undefined> = { g: group, pg: page > 1 ? String(page) : undefined, ...patch };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/campanhas/${c.id}?${s}` : `/campanhas/${c.id}`;
  };
  const rangeFrom = matchCount === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeTo = Math.min(page * PAGE_SIZE, matchCount);

  return (
    <div>
      <PageHeader backHref="/campanhas" backLabel="Voltar" title={c.name} subtitle={`${CHANNEL_LABEL[c.channel]} · ${STATUS_LABEL[c.status] ?? c.status}${segName ? ` · público: ${segName}` : ""}`}>
        {c.status === "scheduled" || c.status === "sending" ? (
          <ConfirmSubmitButton
            action={cancelCampaign}
            fields={{ id: c.id }}
            triggerLabel={c.status === "sending" ? "Interromper envio" : "Cancelar envio"}
            triggerClassName="btn btn-sm btn-danger-ghost"
            triggerProps={{ "data-cancel-campaign": c.id }}
            title={c.status === "sending" ? "Interromper o envio desta campanha?" : "Cancelar o envio desta campanha?"}
            description={
              c.status === "sending" ? (
                <>
                  <strong>{c.name}</strong> está em envio. Interromper agora impede os disparos restantes; os contatos que já receberam não são afetados. Esta ação não pode ser desfeita.
                </>
              ) : (
                <>
                  <strong>{c.name}</strong> está agendada{c.scheduledAt ? ` para ${new Date(c.scheduledAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })}` : ""} e ainda não foi enviada. Cancelar agora impede o disparo; esta ação não pode ser desfeita. Nada é enviado aos contatos.
                </>
              )
            }
            confirmLabel={c.status === "sending" ? "Interromper envio" : "Cancelar envio"}
            cancelLabel={c.status === "sending" ? "Continuar enviando" : "Manter agendada"}
            successMessage={c.status === "sending" ? "Envio interrompido." : "Campanha cancelada."}
          />
        ) : null}
      </PageHeader>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4" data-campaign-tiles>
        <StatLink label="Destinatários" value={total} href={qs({ g: undefined, pg: undefined })} active={!group} />
        <StatLink label="Enviadas" value={tile("sent") + tile("delivered")} tone="ok" href={qs({ g: group === "sent" ? undefined : "sent", pg: undefined })} active={group === "sent"} filter="sent" />
        <StatLink label="Responderam" value={tile("replied")} tone="brand" href={qs({ g: group === "replied" ? undefined : "replied", pg: undefined })} active={group === "replied"} filter="replied" />
        <StatLink label="Ignoradas" value={tile("skipped") + tile("failed")} tone="muted" href={qs({ g: group === "skipped" ? undefined : "skipped", pg: undefined })} active={group === "skipped"} filter="skipped" />
      </div>

      {c.body ? (
        <div className="card card-pad mb-4">
          <div className="label">Mensagem</div>
          {tplName ? <div className="mb-1 text-xs text-faint">Modelo: {tplName}</div> : null}
          <p className="whitespace-pre-wrap text-sm text-ink">{c.body}</p>
        </div>
      ) : null}

      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-ink">
          Entrega por contato{group ? ` · ${group === "sent" ? "Enviadas" : group === "replied" ? "Responderam" : "Ignoradas"}` : ""}
        </h2>
        {matchCount > 0 ? (
          <span className="text-xs text-faint" data-campaign-range>
            {rangeFrom}–{rangeTo} de {matchCount}
          </span>
        ) : null}
      </div>
      {recips.length === 0 ? (
        <div className="empty">
          <p className="text-sm text-faint">
            {group ? "Nenhum destinatário neste filtro." : "Ainda sem destinatários materializados."}
          </p>
          {group ? (
            <Link href={qs({ g: undefined, pg: undefined })} className="btn btn-outline mt-3" data-campaign-clear>Ver todos</Link>
          ) : null}
        </div>
      ) : (
        <>
          <div className="space-y-1.5" data-campaign-recips>
            {recips.map((r) => (
              <div key={r.id} className="card flex items-center justify-between gap-3 px-4 py-2.5">
                <Link href={`/pacientes/${r.patientId}`} className="truncate text-sm font-medium text-ink hover:underline">{r.name}</Link>
                <div className="flex items-center gap-2 text-xs text-faint">
                  {r.repliedAt ? <span>{timeAgo(r.repliedAt)}</span> : null}
                  {r.skipReason ? <span>{r.skipReason}</span> : null}
                  <span className={`badge ${r.status === "replied" ? "badge-info" : r.status === "sent" || r.status === "delivered" ? "badge-success" : r.status === "failed" ? "badge-danger" : "badge-muted"}`}>
                    {REC_LABEL[r.status] ?? r.status}
                  </span>
                </div>
              </div>
            ))}
          </div>
          {pageCount > 1 ? (
            <nav className="mt-4 flex items-center justify-between gap-3 text-sm" aria-label="Paginação de destinatários" data-campaign-pagination>
              {page > 1 ? (
                <Link href={qs({ pg: page - 1 === 1 ? undefined : String(page - 1) })} className="btn btn-sm btn-outline" data-page-prev>Anteriores<LinkPending /></Link>
              ) : <span />}
              <span className="text-xs text-faint">Página {page} de {pageCount}</span>
              {page < pageCount ? (
                <Link href={qs({ pg: String(page + 1) })} className="btn btn-sm btn-outline" data-page-next>Próximos<LinkPending /></Link>
              ) : <span />}
            </nav>
          ) : null}
        </>
      )}
    </div>
  );
}

function StatLink({
  label,
  value,
  tone,
  href,
  active,
  filter,
}: {
  label: string;
  value: number;
  tone?: "ok" | "brand" | "muted";
  href: string;
  active: boolean;
  filter?: string;
}) {
  const color = tone === "ok" ? "text-emerald-600" : tone === "brand" ? "text-brand" : tone === "muted" ? "text-faint" : "text-ink";
  return (
    <Link
      href={href}
      data-campaign-filter={filter ?? "all"}
      data-active={active ? "1" : undefined}
      className={`card card-pad block text-left transition-[box-shadow,border-color] hover:border-brand/40 ${active ? "ring-2 ring-brand/60 border-brand/40" : ""}`}
      aria-pressed={active}
    >
      <div className="flex items-center gap-1.5">
        <span className={`text-2xl font-bold ${color}`}>{value}</span>
        <LinkPending />
      </div>
      <div className="text-xs text-faint">{label}</div>
    </Link>
  );
}
