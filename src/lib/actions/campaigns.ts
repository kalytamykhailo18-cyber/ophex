"use server";

// Fase 5 §5.2 — Compor e disparar uma campanha única a um público. WhatsApp exige
// modelo aprovado (regra da Meta para mensagem fora da janela de 24h). E-mail usa
// assunto + corpo. O disparo materializa os destinatários e começa a enviar já
// (o restante segue no tick do motor), sempre excluindo quem se descadastrou.
import { and, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { campaigns, segments, whatsappTemplates } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { isEmptyDef, sanitizeDef } from "@/lib/segments";
import { processCampaigns } from "@/lib/automation/campaigns";

const CAP = "automations.view" as const;

export async function createAndSendCampaign(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);

  const name = String(formData.get("name") ?? "").trim();
  const segmentId = String(formData.get("segmentId") ?? "").trim();
  const channel = String(formData.get("channel") ?? "whatsapp") === "email" ? "email" : "whatsapp";
  const templateId = String(formData.get("templateId") ?? "").trim() || null;
  const subject = String(formData.get("subject") ?? "").trim() || null;
  const body = String(formData.get("body") ?? "").trim();
  if (!name || !segmentId) return;

  // Público precisa existir, ser do inquilino e ter critérios.
  const [seg] = await db
    .select()
    .from(segments)
    .where(and(eq(segments.id, segmentId), eq(segments.companyId, user.companyId)))
    .limit(1);
  if (!seg) return;
  const def = sanitizeDef(seg.definition);
  if (isEmptyDef(def)) return;

  let useTemplateId: string | null = null;
  if (channel === "whatsapp") {
    // Regra de modelo (§5.3): broadcast exige um modelo APROVADO da empresa.
    if (!templateId) return;
    const [tpl] = await db
      .select({ id: whatsappTemplates.id, status: whatsappTemplates.status })
      .from(whatsappTemplates)
      .where(and(eq(whatsappTemplates.id, templateId), eq(whatsappTemplates.companyId, user.companyId)))
      .limit(1);
    if (!tpl || tpl.status !== "approved") return;
    useTemplateId = tpl.id;
  } else {
    // E-mail exige assunto e corpo.
    if (!subject || !body) return;
  }

  const [created] = await db
    .insert(campaigns)
    .values({
      companyId: user.companyId,
      clinicId: user.clinicId ?? null,
      name,
      channel,
      templateId: useTemplateId,
      subject,
      body,
      segmentId: seg.id,
      segmentSnapshot: def as Record<string, unknown>,
      status: "sending",
      startedAt: new Date(),
      createdBy: user.id,
    })
    .returning({ id: campaigns.id });

  // Começa a enviar já (melhor esforço); o tick do motor continua o que sobrar.
  try {
    await processCampaigns(new Date());
  } catch {
    // silencioso: o tick do cron retoma o envio.
  }

  revalidatePath("/campanhas");
  if (created) redirect(`/campanhas/${created.id}`);
}

export async function cancelCampaign(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;
  // Só cancela o que ainda não terminou; preserva o histórico do que já saiu.
  await db
    .update(campaigns)
    .set({ status: "canceled", finishedAt: new Date() })
    .where(and(eq(campaigns.id, id), eq(campaigns.companyId, user.companyId), eq(campaigns.status, "scheduled")));
  revalidatePath("/campanhas");
}
