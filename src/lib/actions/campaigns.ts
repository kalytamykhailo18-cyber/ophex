"use server";

// Fase 5 §5.2 — Compor e disparar uma campanha única a um público. WhatsApp exige
// modelo aprovado (regra da Meta para mensagem fora da janela de 24h). E-mail usa
// assunto + corpo. O disparo materializa os destinatários e começa a enviar já
// (o restante segue no tick do motor), sempre excluindo quem se descadastrou.
import { and, eq, inArray } from "drizzle-orm";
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

// Resultado tipado (§52-56): o disparo pode recusar por uma condição que a
// validação do formulário não pega no momento do envio (o horário agendado
// venceu enquanto o diálogo estava aberto, o modelo deixou de ser aprovado, o
// público ficou sem critérios). Antes a ação retornava void e só redirecionava
// no sucesso; em qualquer recusa o cliente ficava preso em "enviando" para
// sempre, sem erro e sem como recuperar. Agora cada recusa tem um motivo claro.
export type CreateCampaignResult = { ok: true; id: string } | { ok: false; error: string };

export async function createAndSendCampaign(formData: FormData): Promise<CreateCampaignResult> {
  const user = await requireUser();
  await assertCap(user, CAP);

  const name = String(formData.get("name") ?? "").trim();
  const segmentId = String(formData.get("segmentId") ?? "").trim();
  const channel = String(formData.get("channel") ?? "whatsapp") === "email" ? "email" : "whatsapp";
  const templateId = String(formData.get("templateId") ?? "").trim() || null;
  const subject = String(formData.get("subject") ?? "").trim() || null;
  const body = String(formData.get("body") ?? "").trim();
  if (!name || !segmentId) return { ok: false, error: "Informe um nome e escolha um público antes de disparar." };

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
    if (!d || d.getTime() <= now || d.getTime() > now + MAX_SCHEDULE_DAYS * 24 * 3600 * 1000)
      return { ok: false, error: "O horário de agendamento precisa estar no futuro e dentro de 60 dias. Escolha uma nova data." };
    scheduledAt = d;
  }

  // Público precisa existir, ser do inquilino e ter critérios.
  const [seg] = await db
    .select()
    .from(segments)
    .where(and(eq(segments.id, segmentId), eq(segments.companyId, user.companyId)))
    .limit(1);
  if (!seg) return { ok: false, error: "Público não encontrado. Atualizamos a tela; escolha um público existente." };
  const def = sanitizeDef(seg.definition);
  if (isEmptyDef(def)) return { ok: false, error: "O público selecionado não tem critérios. Edite o público antes de disparar." };

  let useTemplateId: string | null = null;
  if (channel === "whatsapp") {
    // Regra de modelo (§5.3): broadcast exige um modelo APROVADO da empresa.
    if (!templateId) return { ok: false, error: "Selecione um modelo aprovado para o envio por WhatsApp." };
    const [tpl] = await db
      .select({ id: whatsappTemplates.id, status: whatsappTemplates.status })
      .from(whatsappTemplates)
      .where(and(eq(whatsappTemplates.id, templateId), eq(whatsappTemplates.companyId, user.companyId)))
      .limit(1);
    if (!tpl || tpl.status !== "approved")
      return { ok: false, error: "O modelo escolhido não está mais disponível ou deixou de ser aprovado. Escolha outro modelo." };
    useTemplateId = tpl.id;
  } else {
    // E-mail exige assunto e corpo.
    if (!subject || !body) return { ok: false, error: "Informe o assunto e a mensagem do e-mail." };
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
  if (!created) return { ok: false, error: "Não foi possível criar a campanha agora. Tente novamente." };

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
  // Sucesso tipado: o cliente navega para a campanha criada (antes a ação
  // redirecionava aqui; a navegação foi movida para o cliente para que uma recusa
  // possa voltar um erro em vez de pendurar a tela).
  return { ok: true, id: created.id };
}

export type CancelCampaignResult = { ok: true } | { ok: false; error: string };

export async function cancelCampaign(formData: FormData): Promise<CancelCampaignResult> {
  const user = await requireUser();
  await assertCap(user, CAP);
  const id = String(formData.get("id") ?? "").trim();
  if (!id) return { ok: false, error: "Não foi possível identificar a campanha. Atualizamos a tela." };
  // Cancela o que ainda não terminou: uma AGENDADA (nada sai) ou uma EM ENVIO
  // (interrompe os disparos restantes; quem já recebeu não é afetado). Antes só
  // "scheduled" era cancelável, então uma campanha grande, que fica "sending" por
  // vários ticks do motor, não tinha como ser parada — um disparo errado para uma
  // lista grande seguia até o fim. O motor (processCampaigns) respeita este estado:
  // ao reivindicar relê o status e pula o que foi cancelado, e a escrita final de
  // "sent" é condicionada a "sending", então não ressuscita uma cancelada.
  // O RETURNING revela se algo foi realmente cancelado: se a campanha concluiu
  // (status→"sent") entre carregar a página e confirmar, o WHERE não casa nenhuma
  // linha. Sem isto o botão mostrava "Envio interrompido." mesmo quando o envio já
  // tinha terminado e TODOS os contatos haviam recebido — um falso sucesso (§52-56).
  const [row] = await db
    .update(campaigns)
    .set({ status: "canceled", finishedAt: new Date() })
    .where(and(eq(campaigns.id, id), eq(campaigns.companyId, user.companyId), inArray(campaigns.status, ["scheduled", "sending"])))
    .returning({ id: campaigns.id });
  revalidatePath("/campanhas");
  revalidatePath(`/campanhas/${id}`);
  if (!row) {
    return {
      ok: false,
      error: "Esta campanha já foi concluída ou cancelada antes da ação. Nada foi alterado; atualizamos a tela.",
    };
  }
  return { ok: true };
}
