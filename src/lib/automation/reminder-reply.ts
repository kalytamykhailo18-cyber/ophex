import "server-only";
import { and, eq, desc, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { appointments, patients, waMessages, waConversations, automationJobs, whatsappChannels } from "@/db/schema";
import { providerSend } from "@/lib/whatsapp/provider";
import { logAudit } from "@/lib/audit";
import { reopenWaitlistForCanceledAppointment } from "@/lib/waitlist";
import { removeAppointmentFromCalendar } from "@/lib/calendar/sync";
import { cancelOpenChargesForAppointment } from "@/lib/actions/payments";
import type { WebhookChannel } from "@/lib/whatsapp/inbound";

/**
 * Fase 5 §2.2 — Confirmação com um toque. Quando enviamos um lembrete de consulta
 * (motor da automação) e o paciente responde SIM / REAGENDAR / CANCELAR, aplicamos
 * a transição real na consulta que o lembrete tratava — sem depender do add-on de
 * IA. O vínculo com a consulta certa vem do próprio registro do trabalho de
 * lembrete (automationJobs), então "sim" só confirma quando havia de fato um
 * lembrete pendente para aquele paciente, evitando falso positivo.
 */

export type ReminderReplyAction = "confirmed" | "canceled" | "reschedule";
export type ReminderReplyResult = { handled: boolean; action?: ReminderReplyAction; appointmentId?: string };

// Normaliza a resposta: minúsculas, sem acento, sem pontuação/símbolo nas bordas.
// A faixa de borda tem de ser tão tolerante quanto a do opt-out de campanha
// (normOptOut): um paciente responde "Sim?", "Confirmar!", "2)" (reply a um menu
// numerado) ou "ok." — antes, a faixa estreita [\s.!,;] deixava passar "?" e ")",
// a palavra-chave não casava e a confirmação com um toque (§2.2/§4.58) caía em
// silêncio na fila de IA/humano, um resultado pior que nem o paciente nem a equipe
// veem acontecer. Remove qualquer não-alfanumérico das bordas (flag u), mantendo o
// espaço interno para as formas de duas palavras.
function norm(s: string): string {
  return (s || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Palavras-chave exatas (mensagem inteira), para não confundir com um texto maior.
const CONFIRM = new Set(["sim", "1", "confirmar", "confirmo", "confirmado", "ok"]);
const CANCEL = new Set(["cancelar", "3", "cancela", "cancelo", "cancelado"]);
const RESCHEDULE = new Set(["reagendar", "2", "remarcar", "mudar"]);

function classify(text: string): ReminderReplyAction | null {
  const n = norm(text);
  if (CONFIRM.has(n)) return "confirmed";
  if (CANCEL.has(n)) return "canceled";
  if (RESCHEDULE.has(n)) return "reschedule";
  return null;
}

// Canal conectado da empresa, para enviar a resposta de confirmação ao paciente.
async function connectedChannel(companyId: string, prefer: WebhookChannel): Promise<{ id: string; mode: string; phoneNumberId: string | null } | null> {
  if (prefer.status === "connected") return { id: prefer.id, mode: prefer.mode, phoneNumberId: prefer.phoneNumberId };
  const [c] = await db
    .select({ id: whatsappChannels.id, mode: whatsappChannels.mode, phoneNumberId: whatsappChannels.phoneNumberId })
    .from(whatsappChannels)
    .where(and(eq(whatsappChannels.companyId, companyId), eq(whatsappChannels.status, "connected")))
    .limit(1);
  return c ?? null;
}

async function reply(channel: { id: string; mode: string; phoneNumberId: string | null }, companyId: string, conversationId: string, phone: string, body: string, detail: string): Promise<void> {
  const result = await providerSend({ mode: channel.mode, phoneNumberId: channel.phoneNumberId, toPhone: phone, kind: "text", body });
  await db.insert(waMessages).values({
    companyId,
    conversationId,
    channelId: channel.id,
    direction: "out",
    kind: "text",
    body,
    providerMessageId: result.ok ? result.providerMessageId : null,
    status: result.ok ? "sent" : "failed",
    statusDetail: result.ok ? detail : result.error,
  });
  await db.update(waConversations).set({ lastMessageAt: new Date(), channelId: channel.id }).where(eq(waConversations.id, conversationId));
}

// Tenta tratar uma resposta de texto como confirmação do lembrete. Devolve
// handled=false quando não é uma palavra-chave ou não há lembrete pendente — aí o
// fluxo normal (IA/fila humana) segue inalterado.
export async function handleReminderReply(
  channel: WebhookChannel,
  ctx: { conversationId: string; patientId: string; phone: string; text: string },
): Promise<ReminderReplyResult> {
  const action = classify(ctx.text);
  if (!action) return { handled: false };

  // A consulta que o último lembrete tratava (vínculo preciso via o trabalho).
  // Janela de 7 dias: só vale logo após um lembrete real.
  const horizon = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const [job] = await db
    .select({ apptId: appointments.id, status: appointments.status })
    .from(automationJobs)
    .innerJoin(appointments, eq(appointments.id, automationJobs.refId))
    .where(
      and(
        eq(automationJobs.companyId, channel.companyId),
        eq(automationJobs.kind, "reminder.appointment"),
        eq(automationJobs.status, "done"),
        eq(appointments.patientId, ctx.patientId),
        gte(automationJobs.processedAt, horizon),
      ),
    )
    .orderBy(desc(automationJobs.processedAt))
    .limit(1);
  if (!job) return { handled: false };

  // Relê o estado atual da consulta (pode ter mudado desde o lembrete).
  const [appt] = await db
    .select({ id: appointments.id, status: appointments.status })
    .from(appointments)
    .where(eq(appointments.id, job.apptId))
    .limit(1);
  if (!appt) return { handled: false };

  const ch = await connectedChannel(channel.companyId, channel);

  // Nome para a trilha de auditoria (ator do sistema, sem usuário).
  const sysActor = { id: null, name: "Confirmação automática", companyId: channel.companyId };

  if (action === "confirmed") {
    if (appt.status === "scheduled") {
      // Confirmação atômica: só vira scheduled→confirmed se a consulta AINDA está
      // "scheduled". Sem a condição, uma resposta tardia do paciente, após a
      // consulta ter sido cancelada/remarcada entre a leitura e aqui, ressuscitaria
      // uma consulta cancelada para "confirmed" (um UPDATE cego fura o mapa de
      // transições). Se perdeu a corrida, não força: devolve para a equipe/IA.
      const won = await db
        .update(appointments)
        .set({ status: "confirmed" })
        .where(and(eq(appointments.id, appt.id), eq(appointments.status, "scheduled")))
        .returning({ id: appointments.id });
      if (won.length === 0) return { handled: false };
      await logAudit(sysActor, { action: "appointment.confirm", targetType: "appointment", targetId: appt.id, detail: "Paciente confirmou a consulta pelo lembrete." });
      if (ch) await reply(ch, channel.companyId, ctx.conversationId, ctx.phone, "Perfeito, sua consulta está confirmada. Até lá!", "Confirmação automática");
      return { handled: true, action: "confirmed", appointmentId: appt.id };
    }
    if (appt.status === "confirmed") {
      // Já confirmada (resposta repetida): idempotente, apenas reafirma.
      if (ch) await reply(ch, channel.companyId, ctx.conversationId, ctx.phone, "Sua consulta já está confirmada. Até lá!", "Confirmação automática");
      return { handled: true, action: "confirmed", appointmentId: appt.id };
    }
    if (appt.status === "pending_payment") {
      // Confirmar antes do pagamento é override de gestão (spec 7.1): não forçamos.
      if (ch) await reply(ch, channel.companyId, ctx.conversationId, ctx.phone, "Recebi sua confirmação. Falta concluir o pagamento para garantir o horário. Qualquer dúvida, a equipe ajuda por aqui.", "Confirmação automática (pendente de pagamento)");
      return { handled: true, action: "confirmed", appointmentId: appt.id };
    }
    return { handled: false };
  }

  if (action === "canceled") {
    if (["scheduled", "pending_payment", "confirmed"].includes(appt.status)) {
      // Cancelamento atômico: condiciona a um estado ainda cancelável e só o
      // vencedor (RETURNING com linha) dispara os efeitos (fila de espera, agenda
      // do Google, cobranças, auditoria, resposta). Sem isto, uma consulta já
      // cancelada/concluída por outro caminho entre a leitura e aqui refaria todos
      // os efeitos e mandaria uma 2a resposta de cancelamento ao paciente.
      const won = await db
        .update(appointments)
        .set({ status: "canceled", canceledReason: "Cancelado pelo paciente via lembrete." })
        .where(and(eq(appointments.id, appt.id), inArray(appointments.status, ["scheduled", "pending_payment", "confirmed"])))
        .returning({ id: appointments.id });
      if (won.length === 0) return { handled: false };
      // Devolve à lista de espera quem havia sido encaixado nesta vaga.
      await reopenWaitlistForCanceledAppointment(channel.companyId, appt.id, { id: null, name: "Paciente (via lembrete)" });
      // Consulta cancelada libera o horário: tira o espelho da agenda do Google.
      await removeAppointmentFromCalendar(channel.companyId, appt.id);
      // Cancela cobrança(s) aberta(s) vinculada(s): o paciente cancelou pelo
      // lembrete, não deve seguir com cobrança viva (espelho do cancelCharge).
      await cancelOpenChargesForAppointment(channel.companyId, appt.id, "Consulta cancelada pelo paciente via lembrete");
      await logAudit(sysActor, { action: "appointment.cancel", targetType: "appointment", targetId: appt.id, detail: "Paciente cancelou a consulta pelo lembrete." });
      if (ch) await reply(ch, channel.companyId, ctx.conversationId, ctx.phone, "Tudo bem, sua consulta foi cancelada. Quando quiser, é só chamar para marcar outro horário.", "Cancelamento pelo lembrete");
      return { handled: true, action: "canceled", appointmentId: appt.id };
    }
    return { handled: false };
  }

  // reschedule: não mexe na consulta; devolve a conversa para a equipe humana.
  await db.update(waConversations).set({ unread: true, status: "open", lastMessageAt: new Date() }).where(eq(waConversations.id, ctx.conversationId));
  await logAudit(sysActor, { action: "appointment.reschedule_requested", targetType: "appointment", targetId: appt.id, detail: "Paciente pediu para remarcar pelo lembrete." });
  if (ch) await reply(ch, channel.companyId, ctx.conversationId, ctx.phone, "Sem problema. A nossa equipe vai te ajudar a encontrar um novo horário.", "Pedido de remarcação pelo lembrete");
  return { handled: true, action: "reschedule", appointmentId: appt.id };
}
