import Link from "next/link";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { segments, whatsappTemplates } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { evaluateSegment } from "@/lib/segments-server";
import { SEGMENT_MAX } from "@/lib/segments";
import PageHeader from "@/components/PageHeader";
import CampaignComposer from "@/components/campanhas/CampaignComposer";

export const metadata = { title: "Nova campanha" };

export default async function NovaCampanhaPage({ searchParams }: { searchParams: Promise<{ segment?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "automations.view");
  const sp = await searchParams;

  const segRaw = await db
    .select({ id: segments.id, name: segments.name, definition: segments.definition })
    .from(segments)
    .where(eq(segments.companyId, user.companyId))
    .orderBy(desc(segments.createdAt));
  // Quantos contatos elegíveis cada público alcança AGORA — mesma avaliação (e
  // exclusões LGPD) e o MESMO teto (SEGMENT_MAX) que o disparo usa, para o número
  // da prévia e do diálogo de confirmação baterem com o que será enviado (a tela
  // onde o envio irreversível é confirmado).
  const segRows = await Promise.all(
    segRaw.map(async (s) => {
      const { count } = await evaluateSegment({ companyId: user.companyId, clinicId: user.clinicId ?? null }, s.definition, { limit: SEGMENT_MAX });
      return { id: s.id, name: s.name, count };
    }),
  );
  const tplRows = await db
    .select({ id: whatsappTemplates.id, name: whatsappTemplates.name, bodyText: whatsappTemplates.bodyText })
    .from(whatsappTemplates)
    .where(and(eq(whatsappTemplates.companyId, user.companyId), eq(whatsappTemplates.status, "approved")))
    .orderBy(whatsappTemplates.name);

  return (
    <div className="stagger">
      <PageHeader title="Nova campanha" subtitle="Uma mensagem única para um público, respeitando opt-in, regras de modelo e quem pediu para não receber.">
        <Link href="/campanhas" className="btn btn-outline">Voltar</Link>
      </PageHeader>

      {segRows.length === 0 ? (
        <div className="empty">
          <p className="text-sm font-medium text-ink">Nenhum público ainda</p>
          <p className="text-xs text-faint">Monte um público primeiro para escolher quem receberá a campanha.</p>
          <Link href="/campanhas" className="btn btn-primary mt-3">Montar público</Link>
        </div>
      ) : (
        <CampaignComposer segments={segRows} templates={tplRows} preselectSegmentId={sp.segment} />
      )}
    </div>
  );
}
