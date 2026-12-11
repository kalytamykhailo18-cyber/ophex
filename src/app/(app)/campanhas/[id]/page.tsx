import Link from "next/link";
import { notFound } from "next/navigation";
import { and, desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, campaignRecipients, patients, segments, whatsappTemplates } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { timeAgo } from "@/lib/format";
import PageHeader from "@/components/PageHeader";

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

export default async function CampaignDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  const { id } = await params;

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
    .where(eq(campaignRecipients.campaignId, c.id))
    .orderBy(desc(campaignRecipients.sentAt))
    .limit(500);

  const tile = (k: string) => stats.get(k) ?? 0;

  return (
    <div>
      <PageHeader title={c.name} subtitle={`${CHANNEL_LABEL[c.channel]} · ${STATUS_LABEL[c.status] ?? c.status}${segName ? ` · público: ${segName}` : ""}`}>
        <Link href="/campanhas" className="btn btn-outline">Voltar</Link>
      </PageHeader>

      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Destinatários" value={total} />
        <Stat label="Enviadas" value={tile("sent") + tile("delivered")} tone="ok" />
        <Stat label="Responderam" value={tile("replied")} tone="brand" />
        <Stat label="Ignoradas" value={tile("skipped") + tile("failed")} tone="muted" />
      </div>

      {c.body ? (
        <div className="card card-pad mb-4">
          <div className="label">Mensagem</div>
          {tplName ? <div className="mb-1 text-xs text-faint">Modelo: {tplName}</div> : null}
          <p className="whitespace-pre-wrap text-sm text-ink">{c.body}</p>
        </div>
      ) : null}

      <h2 className="mb-2 text-sm font-semibold text-ink">Entrega por contato</h2>
      {recips.length === 0 ? (
        <div className="empty"><p className="text-sm text-faint">Ainda sem destinatários materializados.</p></div>
      ) : (
        <div className="space-y-1.5">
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
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "ok" | "brand" | "muted" }) {
  const color = tone === "ok" ? "text-emerald-600" : tone === "brand" ? "text-brand" : tone === "muted" ? "text-faint" : "text-ink";
  return (
    <div className="card card-pad">
      <div className={`text-2xl font-bold ${color}`}>{value}</div>
      <div className="text-xs text-faint">{label}</div>
    </div>
  );
}
