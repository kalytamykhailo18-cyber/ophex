import Link from "next/link";
import { and, desc, eq, isNotNull, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { segments, tags, patients, customFields, campaigns } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { stageLabel, type Stage } from "@/lib/stages";
import { sanitizeDef, SEGMENT_MAX } from "@/lib/segments";
import { evaluateSegment } from "@/lib/segments-server";
import { deleteSegment } from "@/lib/actions/segments";
import PageHeader from "@/components/PageHeader";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import SegmentForm from "@/components/campanhas/SegmentForm";
import { IconFunnel, IconMessage, IconChevron } from "@/components/icons";

export const metadata = { title: "Campanhas" };

const STAGE_KEYS: Stage[] = ["lead", "contacted", "scheduled", "attended", "follow_up"];

export default async function CampanhasPage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  const sp = await searchParams;

  // Dados para o construtor de público.
  const tagRows = await db.select({ id: tags.id, name: tags.name }).from(tags).where(eq(tags.companyId, user.companyId)).orderBy(tags.name);
  const cfRows = await db
    .select({ key: customFields.key, label: customFields.label })
    .from(customFields)
    .where(and(eq(customFields.companyId, user.companyId), eq(customFields.entity, "contact")))
    .orderBy(customFields.label);
  const sourceRows = await db
    .selectDistinct({ source: patients.source })
    .from(patients)
    .where(and(eq(patients.companyId, user.companyId), isNotNull(patients.source), ne(patients.source, "")))
    .orderBy(patients.source);
  const sources = sourceRows.map((r) => r.source!).filter(Boolean);
  const stageOpts = STAGE_KEYS.map((k) => ({ key: k, label: stageLabel[k] }));

  // Públicos salvos, com a contagem ao vivo de cada um.
  const saved = await db
    .select()
    .from(segments)
    .where(eq(segments.companyId, user.companyId))
    .orderBy(desc(segments.createdAt));
  // Contagem ao vivo de cada público em paralelo: eram awaits sequenciais (N+1),
  // então a latência da página crescia linearmente com o nº de públicos salvos.
  const countPairs = await Promise.all(
    saved.map(async (s) => {
      const { count } = await evaluateSegment({ companyId: user.companyId, clinicId: user.clinicId }, s.definition, { limit: SEGMENT_MAX });
      return [s.id, count] as const;
    }),
  );
  const counts = new Map<string, number>(countPairs);

  const campaignRows = await db
    .select({ id: campaigns.id, name: campaigns.name, channel: campaigns.channel, status: campaigns.status, createdAt: campaigns.createdAt })
    .from(campaigns)
    .where(eq(campaigns.companyId, user.companyId))
    .orderBy(desc(campaigns.createdAt))
    .limit(50);
  const campaignStatusLabel: Record<string, string> = { draft: "Rascunho", scheduled: "Agendada", sending: "Enviando", sent: "Concluída", canceled: "Cancelada" };

  const editing = sp.edit ? saved.find((s) => s.id === sp.edit) : null;
  const initial = editing
    ? { id: editing.id, name: editing.name, description: editing.description, def: sanitizeDef(editing.definition) }
    : null;

  return (
    <div>
      <PageHeader
        Icon={IconMessage}
        iconColor="#db2777"
        title="Campanhas"
        subtitle="Fale com o grupo certo de pacientes de uma vez só: monte um público por critérios e dispare uma mensagem única, sempre respeitando quem pediu para não receber."
      >
        <Link href="/campanhas/nova" className="btn btn-primary">Nova campanha</Link>
      </PageHeader>

      {campaignRows.length > 0 ? (
        <div className="mb-6">
          <h2 className="mb-2 text-sm font-semibold text-ink">Campanhas</h2>
          <div className="stagger-cards space-y-1.5">
            {campaignRows.map((c) => (
              <Link key={c.id} href={`/campanhas/${c.id}`} className="group card card-hover flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="truncate text-sm font-medium text-ink transition-colors group-hover:text-brand">{c.name}</span>
                <span className="flex items-center gap-2 text-xs text-faint">
                  <span>{c.channel === "email" ? "E-mail" : "WhatsApp"}</span>
                  <span className="badge badge-muted">{campaignStatusLabel[c.status] ?? c.status}</span>
                  <IconChevron className="h-4 w-4 shrink-0 text-faint transition-transform group-hover:translate-x-0.5 group-hover:text-brand" />
                </span>
              </Link>
            ))}
          </div>
          {campaignRows.length === 50 ? (
            <p className="pt-1.5 text-xs text-faint" data-campaigns-capped>Mostrando as 50 campanhas mais recentes. As demais seguem registradas nos relatórios.</p>
          ) : null}
        </div>
      ) : null}

      <div className="mb-6">
        <h2 className="mb-2 text-sm font-semibold text-ink">{initial ? "Editar público" : "Novo público"}</h2>
        <SegmentForm initial={initial} stages={stageOpts} tags={tagRows} sources={sources} customFields={cfRows} />
        {initial ? (
          <div className="mt-2">
            <Link href="/campanhas" className="link text-sm">Cancelar edição e criar um novo</Link>
          </div>
        ) : null}
      </div>

      <h2 className="mb-2 text-sm font-semibold text-ink">Públicos salvos</h2>
      {saved.length === 0 ? (
        <div className="empty">
          <IconFunnel className="mx-auto h-8 w-8 text-faint" />
          <p className="mt-2 text-sm font-medium text-ink">Nenhum público ainda</p>
          <p className="text-xs text-faint">Monte um público acima para reutilizar em campanhas.</p>
        </div>
      ) : (
        <div className="stagger-cards space-y-2">
          {saved.map((s) => (
            <div key={s.id} className={`card card-pad ${editing?.id === s.id ? "ring-2 ring-brand ring-offset-1 ring-offset-canvas" : ""}`} data-segment-editing={editing?.id === s.id ? "1" : undefined}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink">{s.name}</span>
                    <span className="badge badge-info">{counts.get(s.id) ?? 0} contato(s)</span>
                  </div>
                  {s.description ? <p className="mt-1 text-sm text-muted">{s.description}</p> : null}
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Link href={`/campanhas?edit=${s.id}`} aria-current={editing?.id === s.id ? "true" : undefined} className={`btn btn-sm ${editing?.id === s.id ? "btn-primary" : "btn-outline"}`}>{editing?.id === s.id ? "Editando" : "Editar"}</Link>
                  <Link href={`/campanhas/nova?segment=${s.id}`} className="btn btn-sm btn-outline">Criar campanha</Link>
                  <ConfirmSubmitButton
                    action={deleteSegment}
                    fields={{ id: s.id }}
                    triggerLabel="Excluir"
                    triggerClassName="btn btn-sm btn-danger-ghost"
                    title="Excluir este segmento?"
                    description={<>O segmento <strong>{s.name}</strong> será removido. As campanhas já enviadas não são afetadas. Esta ação não pode ser desfeita.</>}
                    confirmLabel="Excluir segmento"
                    successMessage="Segmento excluído."
                  />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
