"use server";

// Fase 5 §5.2 — Compor e disparar uma campanha única a um público. WhatsApp exige
// modelo aprovado (regra da Meta para mensagem fora da janela de 24h). E-mail usa
// assunto + corpo. O disparo materializa os destinatários e começa a enviar já
// (o restante segue no tick do motor), sempre excluindo quem se descadastrou.
import { and, eq, inArray } from "drizzle-orm";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { campaigns, segments, whatsappTemplates } from "@/db/schema";
import { requireUser, assertCap } from "@/lib/guard";
import { isEmptyDef, sanitizeDef } from "@/lib/segments";
import { processCampaigns } from "@/lib/automation/campaigns";
import { parseSaoPauloLocal } from "@/lib/tz";

const CAP = "automations.view" as const;
// Teto de agendamento (§5.2), igual ao da mensagem agendada da caixa de entrada.
const MAX_SCHEDULE_DAYS = 60;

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

  // Agendamento opcional (§5.2): o motor (processCampaigns) já dispara a campanha
  // quando `scheduledAt` chega; aqui só gravamos como "scheduled" em vez de enviar
  // na hora. Precisa ser no futuro e no máximo 60 dias à frente — se vier um valor
  // inválido, abortamos em vez de disparar na hora (não transformamos um
  // agendamento pretendido num envio imediato por engano).
  const scheduledRaw = String(formData.get("scheduledAt") ?? "").trim();
  let scheduledAt: Date | null = null;
  if (scheduledRaw) {
    // O <input datetime-local> manda "YYYY-MM-DDTHH:MM" sem fuso: interpreta no
    // fuso da clínica (Brasília), senão new Date() no servidor (UTC) trataria
    // "14:00" como 14:00Z = 11:00 BRT e a campanha dispararia 3h antes.
    const d = parseSaoPauloLocal(scheduledRaw);
    const now = Date.now();
    if (!d || d.getTime() <= now || d.getTime() > now + MAX_SCHEDULE_DAYS * 24 * 3600 * 1000) return;
    scheduledAt = d;
  }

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
      status: scheduledAt ? "scheduled" : "sending",
      scheduledAt,
      startedAt: scheduledAt ? null : new Date(),
      createdBy: user.id,
    })
    .returning({ id: campaigns.id });

  // Envio imediato: começa a enviar já (melhor esforço) e o tick do motor continua
  // o que sobrar. Agendada: não dispara agora — o tick a captura quando a hora chega.
  if (!scheduledAt) {
    try {
      await processCampaigns(new Date());
    } catch {
      // silencioso: o tick do cron retoma o envio.
    }
  }

  revalidatePath("/campanhas");
  if (created) redirect(`/campanhas/${created.id}`);
}

export async function cancelCampaign(formData: FormData): Promise<void> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return;
  // Cancela o que ainda não terminou: uma AGENDADA (nada sai) ou uma EM ENVIO
  // (interrompe os disparos restantes; quem já recebeu não é afetado). Antes só
  // "scheduled" era cancelável, então uma campanha grande, que fica "sending" por
  // vários ticks do motor, não tinha como ser parada — um disparo errado para uma
  // lista grande seguia até o fim. O motor (processCampaigns) respeita este estado:
  // ao reivindicar relê o status e pula o que foi cancelado, e a escrita final de
  // "sent" é condicionada a "sending", então não ressuscita uma cancelada.
  await db
    .update(campaigns)
    .set({ status: "canceled", finishedAt: new Date() })
    .where(and(eq(campaigns.id, id), eq(campaigns.companyId, user.companyId), inArray(campaigns.status, ["scheduled", "sending"])));
  revalidatePath("/campanhas");
  revalidatePath(`/campanhas/${id}`);
}
