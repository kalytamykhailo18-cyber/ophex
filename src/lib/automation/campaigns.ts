// Fase 5 §5.2–§5.4 — Runtime de disparo de campanhas (um broadcast único a um
// público). Roda dentro do tick do motor: materializa os destinatários a partir
// da fotografia do público, envia em lotes (controle de ritmo), e respeita
// sempre quem pediu para sair (opt-out) e a exigência de modelo aprovado no
// WhatsApp (fora da janela de 24h). Idempotente: um destinatário por campanha
// por contato; reprocessar não reenvia o que já saiu.
import "server-only";
import { and, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { campaigns, campaignRecipients, patients, whatsappTemplates, waMessages, waConversations, clinics } from "@/db/schema";
import { providerSend } from "@/lib/whatsapp/provider";
import { connectedChannel, ensureConversation, renderTemplate } from "@/lib/automation/engine";
import { clinicBookingUrl } from "@/lib/app-url";
import { evaluateSegment } from "@/lib/segments-server";
import { SEGMENT_MAX } from "@/lib/segments";
import { tenantSuspended } from "@/lib/entitlements";

const PER_TICK = 50; // teto de envios por tick — ritmo controlado, nunca em rajada

type CampaignRow = typeof campaigns.$inferSelect;

// Materializa os destinatários de uma campanha a partir da fotografia do público,
// uma única vez (idempotente). Pacientes descadastrados (opt-out) e sem o canal
// exigido entram já como "skipped", com o motivo, para a transparência da entrega.
async function materializeRecipients(c: CampaignRow): Promise<void> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(campaignRecipients)
    .where(eq(campaignRecipients.campaignId, c.id));
  if (n > 0) return; // já materializada

  const { rows } = await evaluateSegment({ companyId: c.companyId, clinicId: c.clinicId }, c.segmentSnapshot ?? {}, { limit: SEGMENT_MAX });
  if (rows.length === 0) return;

  // Estado de consentimento de cada contato, para marcar os opt-out na origem.
  const ids = rows.map((r) => r.id);
  const consentRows = await db
    .select({ id: patients.id, consent: patients.consentStatus })
    .from(patients)
    .where(inArray(patients.id, ids));
  const consent = new Map(consentRows.map((r) => [r.id, r.consent]));

  const values = rows.map((r) => {
    const addr = c.channel === "email" ? r.email : r.phone;
    let status: "queued" | "skipped" = "queued";
    let skipReason: string | null = null;
    if (consent.get(r.id) === "withdrawn") {
      status = "skipped";
      skipReason = "descadastrado";
    } else if (!addr || !addr.trim()) {
      status = "skipped";
      skipReason = c.channel === "email" ? "sem e-mail" : "sem telefone";
    }
    return {
      companyId: c.companyId,
      campaignId: c.id,
      patientId: r.id,
      toAddress: addr ?? null,
      status,
      skipReason,
    };
  });
  // Insere em lote; o índice único (campanha, contato) garante idempotência.
  for (let i = 0; i < values.length; i += 500) {
    await db.insert(campaignRecipients).values(values.slice(i, i + 500)).onConflictDoNothing();
  }
}

// Envia um lote (até PER_TICK) de destinatários em fila. WhatsApp: usa o modelo
// aprovado da campanha (ou o corpo livre dentro do sandbox DEV); registra a saída
// no inbox do contato. E-mail: sem provedor provisionado, fica em espera (seam).
async function sendBatch(c: CampaignRow): Promise<{ sent: number; skipped: number; failed: number }> {
  const queued = await db
    .select({
      id: campaignRecipients.id,
      patientId: campaignRecipients.patientId,
      toAddress: campaignRecipients.toAddress,
      name: patients.name,
      phone: patients.phone,
      consent: patients.consentStatus,
      clinicId: patients.clinicId,
    })
    .from(campaignRecipients)
    .innerJoin(patients, eq(campaignRecipients.patientId, patients.id))
    .where(and(eq(campaignRecipients.campaignId, c.id), eq(campaignRecipients.status, "queued")))
    .limit(PER_TICK);
  if (queued.length === 0) return { sent: 0, skipped: 0, failed: 0 };

  let sent = 0;
  let skipped = 0;
  let failed = 0;

  // Modelo aprovado (WhatsApp). Obrigatório fora da janela de 24h: um broadcast é
  // sempre "frio", então exige modelo APROVADO; sem ele, nada sai. A criação já exige
  // um modelo aprovado, mas ele pode ter sido apagado OU perdido a aprovação (a Meta
  // revoga) entre criar e disparar — e um disparo grande fica "sending" por vários
  // ticks. Antes, se o modelo não fosse resolvido aqui, templateName ficava undefined
  // e o envio caía para TEXTO LIVRE (kind:"text"): recusado pelo provedor oficial fora
  // da janela de 24h e em violação do §5.3, sem nada aparecer na entrega. Agora,
  // sem um modelo aprovado, marca os destinatários deste lote como "failed" com o
  // motivo (entrega transparente) e encerra o lote em vez de mandar texto livre.
  let templateName: string | undefined;
  let bodyTpl = c.body || "";
  if (c.channel === "whatsapp") {
    const [tpl] = c.templateId
      ? await db
          .select({ name: whatsappTemplates.name, bodyText: whatsappTemplates.bodyText, status: whatsappTemplates.status })
          .from(whatsappTemplates)
          .where(and(eq(whatsappTemplates.id, c.templateId), eq(whatsappTemplates.companyId, c.companyId)))
          .limit(1)
      : [];
    if (!tpl || tpl.status !== "approved") {
      const ids = queued.map((q) => q.id);
      await db
        .update(campaignRecipients)
        .set({ status: "failed", skipReason: "modelo não está mais aprovado" })
        .where(inArray(campaignRecipients.id, ids));
      return { sent: 0, skipped: 0, failed: ids.length };
    }
    templateName = tpl.name;
    if (!bodyTpl) bodyTpl = tpl.bodyText;
  }

  const channel = c.channel === "whatsapp" ? await connectedChannel(c.companyId) : null;

  // Mapa clínica -> link de agendamento online, para resolver {agendamento} por
  // destinatário (cada paciente pode pertencer a uma unidade diferente). Fica ""
  // quando a unidade não tem agendamento online ativo; o placeholder some do texto.
  const bookingByClinic = new Map<string, string>();
  if (bodyTpl.includes("{agendamento}")) {
    const rows = await db
      .select({ id: clinics.id, publicSlug: clinics.publicSlug, publicBooking: clinics.publicBooking })
      .from(clinics)
      .where(eq(clinics.companyId, c.companyId));
    for (const cl of rows) bookingByClinic.set(cl.id, clinicBookingUrl(cl.publicSlug, !!cl.publicBooking));
  }

  for (const r of queued) {
    // Guarda de opt-out no momento do envio (pode ter mudado após materializar).
    if (r.consent === "withdrawn") {
      await db.update(campaignRecipients).set({ status: "skipped", skipReason: "descadastrado" }).where(eq(campaignRecipients.id, r.id));
      skipped++;
      continue;
    }

    if (c.channel === "email") {
      // Sem provedor de e-mail provisionado: a campanha é modelada e os
      // destinatários materializados, mas a entrega real depende de contratação.
      // Não simula um envio que não aconteceu (mesmo padrão de lib/notify).
      await db.update(campaignRecipients).set({ status: "skipped", skipReason: "canal de e-mail sem provedor" }).where(eq(campaignRecipients.id, r.id));
      skipped++;
      continue;
    }

    // WhatsApp.
    if (!channel) {
      await db.update(campaignRecipients).set({ status: "failed", skipReason: "sem canal conectado" }).where(eq(campaignRecipients.id, r.id));
      failed++;
      continue;
    }
    if (!r.phone) {
      await db.update(campaignRecipients).set({ status: "skipped", skipReason: "sem telefone" }).where(eq(campaignRecipients.id, r.id));
      skipped++;
      continue;
    }
    const body = renderTemplate(bodyTpl, {
      nome: (r.name || "").split(/\s+/)[0] || r.name || "",
      agendamento: r.clinicId ? bookingByClinic.get(r.clinicId) ?? "" : "",
    });
    const result = await providerSend({
      mode: channel.mode,
      phoneNumberId: channel.phoneNumberId,
      toPhone: r.phone,
      kind: templateName ? "template" : "text",
      body,
      templateName,
    });
    if (result.ok) {
      const convId = r.clinicId ? await ensureConversation(c.companyId, r.clinicId, channel.id, { id: r.patientId, name: r.name, phone: r.phone }) : null;
      if (convId) {
        await db.insert(waMessages).values({
          companyId: c.companyId,
          conversationId: convId,
          channelId: channel.id,
          direction: "out",
          kind: "text",
          body,
          providerMessageId: result.providerMessageId ?? null,
          status: "sent",
          statusDetail: `Campanha: ${c.name}`,
        });
        await db.update(waConversations).set({ lastMessageAt: new Date(), channelId: channel.id }).where(eq(waConversations.id, convId));
      }
      await db
        .update(campaignRecipients)
        .set({ status: "sent", sentAt: new Date(), providerMessageId: result.providerMessageId ?? null, conversationId: convId })
        .where(eq(campaignRecipients.id, r.id));
      sent++;
    } else {
      await db.update(campaignRecipients).set({ status: "failed", skipReason: result.error ?? "falha no envio" }).where(eq(campaignRecipients.id, r.id));
      failed++;
    }
  }
  return { sent, skipped, failed };
}

export async function processCampaigns(now: Date): Promise<{ started: number; sent: number; skipped: number; failed: number }> {
  const due = await db
    .select()
    .from(campaigns)
    .where(
      or(
        eq(campaigns.status, "sending"),
        and(eq(campaigns.status, "scheduled"), isNotNull(campaigns.scheduledAt), lte(campaigns.scheduledAt, now)),
      )!,
    );

  let started = 0;
  let sent = 0;
  let skipped = 0;
  let failed = 0;

  // Reivindicação por campanha a cada tick: uma campanha "sending" fica selecionável
  // em todo tick (envia PER_TICK por vez), então dois ticks sobrepostos rodavam
  // sendBatch na MESMA campanha ao mesmo tempo e os dois selecionavam os mesmos
  // destinatários "queued" → o paciente recebia o broadcast em dobro. Antes de
  // processar, o tick reivindica a campanha (lockedAt livre ou vencido) e libera
  // ao fim; o perdedor pula esta campanha neste tick. Janela de obsolescência
  // recupera uma campanha cujo tick caiu no meio do envio.
  const STALE_LOCK_MS = 10 * 60 * 1000;
  const staleBefore = new Date(now.getTime() - STALE_LOCK_MS);
  for (const c of due) {
    const claimed = await db
      .update(campaigns)
      .set({ lockedAt: now })
      .where(and(eq(campaigns.id, c.id), or(isNull(campaigns.lockedAt), lt(campaigns.lockedAt, staleBefore))))
      .returning({ id: campaigns.id, status: campaigns.status });
    if (claimed.length === 0) continue; // outro tick já processa esta campanha
    // Respeita um cancelamento que chegou entre o SELECT acima e esta reivindicação:
    // não materializa nem envia uma campanha já cancelada (status relido sob a trava).
    if (claimed[0].status === "canceled") {
      await db.update(campaigns).set({ lockedAt: null }).where(eq(campaigns.id, c.id));
      continue;
    }
    // Assinatura suspensa (Fase 7 §6): não dispara broadcast por um inquilino
    // suspenso — mesmo corte da UI, do inbound e da fila de jobs. Só libera a
    // trava e mantém o status (scheduled/sending); a campanha é re-selecionada em
    // cada tick e retoma de onde parou quando o operador reativar.
    if (await tenantSuspended(c.companyId)) {
      await db.update(campaigns).set({ lockedAt: null }).where(eq(campaigns.id, c.id));
      continue;
    }

    try {
      if (c.status === "scheduled") {
        await db.update(campaigns).set({ status: "sending", startedAt: now }).where(and(eq(campaigns.id, c.id), eq(campaigns.status, "scheduled")));
        started++;
        c.status = "sending";
      } else if (!c.startedAt) {
        await db.update(campaigns).set({ startedAt: now }).where(eq(campaigns.id, c.id));
      }

      await materializeRecipients(c);
      const r = await sendBatch(c);
      sent += r.sent;
      skipped += r.skipped;
      failed += r.failed;

      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(campaignRecipients)
        .where(and(eq(campaignRecipients.campaignId, c.id), eq(campaignRecipients.status, "queued")));
      // Encerramento condicionado a "sending": se um cancelamento chegou durante o
      // envio deste lote, não ressuscita a campanha cancelada para "sent".
      if (n === 0) await db.update(campaigns).set({ status: "sent", finishedAt: now }).where(and(eq(campaigns.id, c.id), eq(campaigns.status, "sending")));
    } finally {
      // Libera a reivindicação para o próximo tick continuar a campanha (ou, se
      // um erro interrompeu, para ela poder ser retomada sem esperar a janela).
      await db.update(campaigns).set({ lockedAt: null }).where(eq(campaigns.id, c.id));
    }
  }

  return { started, sent, skipped, failed };
}
