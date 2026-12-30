import "server-only";
import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { whatsappChannels, waConversations, waMessages, patients, clinics } from "@/db/schema";
import { resolveInboundAssignment } from "@/lib/assignment-server";
import { emitNotification, notifyNewInboundMessage } from "@/lib/notify";
import { withContactLock, type ContactTx } from "@/lib/inbox/contact-lock";

// Recebe os webhooks da WhatsApp Cloud API (Meta). No modo sandbox, o mesmo
// formato é postado por um endpoint de teste no DEV; no modo live, é a Meta quem
// chama. Aqui a carga é traduzida para conversas e mensagens do inbox.

export type WebhookChannel = typeof whatsappChannels.$inferSelect;

const digits = (s: string | null | undefined) => (s ?? "").replace(/\D+/g, "");
const last8 = (s: string) => digits(s).slice(-8);

// channelId vem do path da URL. whatsappChannels.id é uma coluna uuid, então um
// valor não-UUID (scanner/requisição forjada contra o caminho do webhook) faria
// o Postgres lançar "invalid input syntax for type uuid" -> 500 não tratado
// (resolveWebhookChannel roda fora do try/catch do GET/POST), em vez do 404 limpo
// de "canal desconhecido". Validamos o formato antes de consultar: a Meta sempre
// chama com o nosso UUID, logo isto só filtra lixo. (Mesmo padrão do Asaas, INC494.)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function resolveWebhookChannel(channelId: string): Promise<WebhookChannel | null> {
  if (!channelId || !UUID_RE.test(channelId)) return null;
  const rows = await db.select().from(whatsappChannels).where(eq(whatsappChannels.id, channelId)).limit(1);
  const row = rows[0];
  // Paridade com Asaas/Instagram/Gmail: um canal DESCONECTADO não processa
  // entrada. Sem isso, um canal removido/nunca-conectado ainda aceitaria webhooks
  // (disparando IA/cobrança). pending/connected/error seguem processando (um
  // recibo real não deve sumir por uma falha de health-check), como nos outros.
  if (!row || row.status === "not_connected") return null;
  return row;
}

// Handshake de verificação do webhook (GET). A Meta envia hub.verify_token; só
// confirma se bate com o token gerado quando o número foi conectado.
export function verifyHandshake(
  channel: WebhookChannel,
  mode: string | null,
  token: string | null,
  challenge: string | null,
): string | null {
  if (mode === "subscribe" && token && channel.verifyToken && token === channel.verifyToken) {
    return challenge ?? "";
  }
  return null;
}

async function clinicForChannel(channel: WebhookChannel): Promise<string> {
  if (channel.clinicId) return channel.clinicId;
  const rows = await db
    .select({ id: clinics.id })
    .from(clinics)
    .where(eq(clinics.companyId, channel.companyId))
    .orderBy(asc(clinics.createdAt))
    .limit(1);
  if (!rows[0]) throw new Error("Empresa sem clínica para vincular a conversa.");
  return rows[0].id;
}

// Acha o contato (paciente) da empresa cujo telefone bate pelos últimos 8 dígitos.
// A correspondência por 8 dígitos é leniente de propósito (tolera o 9º dígito e o
// código do país 55). Se DOIS pacientes colidirem nesse sufixo (ex.: mesmo número
// em DDDs diferentes), NÃO adivinha: atribuir a mensagem ao paciente errado
// vazaria a conversa no histórico de outro. Na ambiguidade deixa sem vínculo (a
// conversa é criada só com o telefone; um humano vincula no inbox) — mais seguro
// do que vincular errado. Correspondência única segue exatamente como antes.
async function matchPatient(companyId: string, phone: string, exec: ContactTx | typeof db = db) {
  const want = last8(phone);
  if (want.length < 6) return null;
  const rows = await exec
    .select({ id: patients.id, name: patients.name, phone: patients.phone })
    .from(patients)
    .where(and(eq(patients.companyId, companyId), isNotNull(patients.phone)));
  const matches = rows.filter((p) => last8(p.phone ?? "") === want);
  return matches.length === 1 ? matches[0] : null;
}

type MediaKind = "text" | "image" | "audio" | "document";

type MetaMessage = {
  from?: string;
  id?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; mime_type?: string; caption?: string };
  audio?: { id?: string; mime_type?: string };
  document?: { id?: string; mime_type?: string; filename?: string; caption?: string };
};
type MetaStatus = { id?: string; status?: string; errors?: { title?: string; message?: string }[] };
type MetaValue = {
  contacts?: { profile?: { name?: string }; wa_id?: string }[];
  messages?: MetaMessage[];
  statuses?: MetaStatus[];
};
type MetaPayload = { entry?: { changes?: { value?: MetaValue }[] }[] };

function describe(m: MetaMessage): { kind: MediaKind; body: string; mediaType: string | null; fileName: string | null } {
  switch (m.type) {
    case "image":
      return { kind: "image", body: m.image?.caption?.trim() || "[imagem]", mediaType: m.image?.mime_type ?? "image/jpeg", fileName: null };
    case "audio":
      return { kind: "audio", body: "[áudio]", mediaType: m.audio?.mime_type ?? "audio/ogg", fileName: null };
    case "document":
      return { kind: "document", body: m.document?.caption?.trim() || m.document?.filename || "[documento]", mediaType: m.document?.mime_type ?? "application/octet-stream", fileName: m.document?.filename ?? null };
    default:
      return { kind: "text", body: m.text?.body?.trim() || "", mediaType: null, fileName: null };
  }
}

// Processa uma carga de webhook: cria/atualiza conversas a partir de mensagens
// recebidas e aplica recibos de entrega (sent/delivered/read/failed).
export async function handleWebhookPayload(channel: WebhookChannel, payload: MetaPayload): Promise<{ messages: number; statuses: number }> {
  let messages = 0;
  let statuses = 0;
  const clinicId = await clinicForChannel(channel);
  // Dados de horário comercial da clínica (para o roteamento por número, §4.5).
  const clinicRows = await db
    .select({ businessHours: clinics.businessHours, timezone: clinics.timezone })
    .from(clinics)
    .where(eq(clinics.id, clinicId))
    .limit(1);
  const clinicInfo = clinicRows[0] ? { businessHours: clinicRows[0].businessHours ?? null, timezone: clinicRows[0].timezone } : null;

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};

      // --- Mensagens recebidas ------------------------------------------
      for (const m of value.messages ?? []) {
        const from = digits(m.from);
        if (!from) continue;
        // Idempotência (webhook at-least-once): a Meta reentrega o mesmo evento em
        // timeouts/retentativas. Reprocessar dispararia de novo os efeitos REAIS
        // abaixo (campanha/opt-out, confirmação de lembrete, agente de IA e chatbot
        // de menu, que executam ferramentas de backend como agendar e cobrar). O
        // wamid (m.id) é único e global; se já há uma mensagem de ENTRADA com esse
        // id nesta empresa, a reentrega é um no-op. (Mesma defesa do webhook Asaas.)
        if (m.id) {
          const dup = await db
            .select({ id: waMessages.id })
            .from(waMessages)
            .where(and(eq(waMessages.companyId, channel.companyId), eq(waMessages.providerMessageId, m.id), eq(waMessages.direction, "in")))
            .limit(1);
          if (dup[0]) continue;
        }
        const profileName = value.contacts?.find((c) => digits(c.wa_id) === from)?.profile?.name;
        const info = describe(m);

        const now = new Date();
        const windowExpiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

        // Resolve o contato + a conversa sob o advisory lock por (empresa,
        // telefone): duas mensagens concorrentes do MESMO contato novo não criam
        // dois leads nem duas conversas (o 2o pedido espera e reaproveita a linha).
        // Só o re-check + os inserts ficam no lock; a mensagem e o restante abaixo
        // rodam fora.
        const resolved = await withContactLock(channel.companyId, `wa:${from}`, async (tx) => {
          const existing = await tx
            .select()
            .from(waConversations)
            .where(and(eq(waConversations.companyId, channel.companyId), eq(waConversations.phone, from)))
            .limit(1);
          if (existing[0]) {
            await tx
              .update(waConversations)
              .set({ lastMessageAt: now, unread: true, status: "open", windowExpiresAt, channelId: existing[0].channelId ?? channel.id, snoozedUntil: null })
              .where(eq(waConversations.id, existing[0].id));
            return {
              conversationId: existing[0].id,
              convPatientId: existing[0].patientId,
              convContactName: existing[0].contactName,
              isNewConversation: false,
              // Paciente "de retorno" = contato que já existia (casado por telefone),
              // mesmo que esta seja a primeira conversa no WhatsApp (§4.3).
              convReturning: true,
              // Atendimento humano assumido (§6.3): se true, a IA não responde.
              convAiPaused: existing[0].aiPaused ?? false,
              // Conversa já existia: ninguém é "novo responsável" a avisar aqui.
              convAssigneeId: null as string | null,
              // A conversa já existia: nenhum lead nasceu agora (sem conversão Lead).
              isNewLead: false,
            };
          }
          // Contato (§5.1/§5.4): casa pelo telefone com um paciente existente ou,
          // se não houver, cria um contato (lead) — sem duplicar.
          const pat = await matchPatient(channel.companyId, from, tx);
          let patientId = pat?.id ?? null;
          const contactName = pat?.name ?? profileName?.trim() ?? from;
          if (!patientId) {
            const [createdPatient] = await tx
              .insert(patients)
              .values({ companyId: channel.companyId, clinicId, name: contactName, phone: from, stage: "lead", source: "WhatsApp" })
              .returning({ id: patients.id });
            patientId = createdPatient.id;
          }
          // Roteamento (§4.3/§4.4/§4.5): setor do número conforme o horário e a
          // regra de distribuição da empresa escolhem o responsável inicial.
          const routed = await resolveInboundAssignment(
            channel.companyId,
            clinicInfo,
            { businessTeamId: channel.businessTeamId, afterTeamId: channel.afterTeamId },
            tx,
          );
          const [conv] = await tx
            .insert(waConversations)
            .values({
              companyId: channel.companyId,
              clinicId,
              channelId: channel.id,
              patientId,
              contactName,
              phone: from,
              assigneeId: routed.assigneeId,
              assignedTeamId: routed.assignedTeamId,
              lastMessageAt: now,
              unread: true,
              windowExpiresAt,
            })
            .returning({ id: waConversations.id });
          return {
            conversationId: conv.id,
            convPatientId: patientId,
            convContactName: contactName,
            isNewConversation: true,
            convReturning: !!pat,
            convAiPaused: false,
            // Responsável resolvido pela distribuição (para avisá-lo da nova conversa).
            convAssigneeId: routed.assigneeId,
            // Lead novo = contato criado agora (não casou com paciente existente).
            isNewLead: !pat,
          };
        });
        const conversationId = resolved.conversationId;
        const convPatientId = resolved.convPatientId;
        const convContactName = resolved.convContactName;
        const isNewConversation = resolved.isNewConversation;
        const convReturning = resolved.convReturning;
        const convAiPaused = resolved.convAiPaused;

        // Fase 7 §1.5: um lead novo vindo do WhatsApp (ex.: anúncio click-to-WhatsApp)
        // é uma conversão Lead (CAPI) — paridade com Instagram/Gmail, que já emitiam.
        // Fora do lock (efeito externo) e só quando o contato nasceu agora; o flag
        // isNewLead vem decidido DENTRO do lock, então uma reentrega concorrente não
        // o redispara. enqueueCapiEvent respeita consentimento e é best-effort.
        if (resolved.isNewLead && convPatientId) {
          try {
            const { enqueueCapiEvent } = await import("@/lib/marketing/capi");
            await enqueueCapiEvent(channel.companyId, { eventName: "Lead", patientId: convPatientId, sourceType: "contact", sourceId: convPatientId });
          } catch { /* silencioso */ }
        }

        // Aviso ao responsável de uma conversa NOVA auto-atribuída pela distribuição
        // (§13: assignments/new messages). Sem isto, o rodízio entregava a conversa a
        // um atendente que só descobria olhando o inbox. Paridade com a atribuição
        // manual (actions/assignment.ts). Fora do lock, best-effort, dedupe por conversa.
        if (isNewConversation && resolved.convAssigneeId) {
          await emitNotification({
            userId: resolved.convAssigneeId,
            companyId: channel.companyId,
            event: "new_conversation",
            title: "Nova conversa atribuída a você",
            body: convContactName,
            href: `/mensagens?c=${conversationId}`,
            entityType: "conversation",
            entityId: conversationId,
            dedupeKey: `new_conversation:${conversationId}:${resolved.convAssigneeId}`,
          });
        }

        // Claim atômico de idempotência: a checagem de wamid acima só blinda a
        // reentrega SEQUENCIAL; numa reentrega CONCORRENTE os dois passam por ela
        // (ambos leem "não existe") e, sem isso, os dois inseririam a mensagem e
        // redisparariam os efeitos REAIS (IA/cobrança/lembrete/campanha). O insert
        // vira a trava: onConflictDoNothing contra o índice único parcial do
        // inbound (empresa, wamid). Só quem de fato inseriu (RETURNING com linha)
        // segue para os efeitos; a reentrega perdedora é no-op. Entradas sem wamid
        // (m.id nulo) não colidem no índice (predicado exige NOT NULL) e seguem.
        const inserted = await db
          .insert(waMessages)
          .values({
            companyId: channel.companyId,
            conversationId,
            channelId: channel.id,
            direction: "in",
            kind: info.kind,
            body: info.body,
            mediaUrl: null,
            mediaType: info.mediaType,
            fileName: info.fileName,
            providerMessageId: m.id ?? null,
            status: "delivered",
          })
          .onConflictDoNothing({ target: [waMessages.companyId, waMessages.providerMessageId], where: sql`direction = 'in' AND provider_message_id IS NOT NULL` })
          .returning({ id: waMessages.id });
        if (inserted.length === 0) continue;
        messages++;

        // §13 "new messages": avisa o responsável de uma mensagem nova numa conversa
        // JÁ existente (a nova já pingou em "new_conversation"). Depois do claim de
        // idempotência (reentrega perdedora caiu no continue acima), dedupe por mensagem.
        if (!isNewConversation) {
          await notifyNewInboundMessage({ companyId: channel.companyId, conversationId, messageId: inserted[0].id, contactName: convContactName });
        }

        // Confirmação com um toque do lembrete (§5 §2.2): uma resposta curta
        // SIM/REAGENDAR/CANCELAR a um lembrete que enviamos aplica a transição
        // real na consulta — determinística, independente do add-on de IA. Só
        // age quando havia um lembrete pendente para o paciente; senão, segue o
        // fluxo normal (IA/fila humana). Best-effort: nunca derruba o inbox.
        // Campanhas (§5.4/§5.5): opt-out por palavra-chave retira o consentimento e
        // encerra o fluxo; uma resposta comum marca o destinatário como "respondeu"
        // (sem interromper). Best-effort: nunca derruba o inbox.
        let campaignHandled = false;
        if (info.kind === "text" && info.body && convPatientId) {
          try {
            const { handleCampaignReply } = await import("@/lib/automation/campaign-inbound");
            const cr = await handleCampaignReply(channel, { conversationId, patientId: convPatientId, phone: from, text: info.body });
            campaignHandled = cr.handled;
          } catch {
            // silencioso.
          }
        }

        // Gate !convAiPaused: quando um humano assumiu a conversa (takeover ou
        // handoff da IA/bot), quem conduz é o humano (§5/§14.5) — a confirmação
        // automática NÃO deve aplicar a transição nem, sobretudo, injetar uma
        // resposta automática ("Perfeito, sua consulta está confirmada...") por
        // cima do operador no meio do atendimento. O "sim/ok/cancelar" do paciente
        // cai na fila do humano (a mensagem já foi gravada acima) e o operador
        // trata pela agenda. Mesmo portão da runtime de IA logo abaixo. Clínica
        // 100% humana não regride: suas conversas ficam aiPaused=false (não há IA
        // de quem assumir), então a confirmação de um toque segue funcionando. O
        // opt-out de campanha acima permanece incondicional (obrigação de LGPD).
        let reminderHandled = false;
        if (!campaignHandled && info.kind === "text" && info.body && convPatientId && !convAiPaused) {
          try {
            const { handleReminderReply } = await import("@/lib/automation/reminder-reply");
            const rr = await handleReminderReply(channel, { conversationId, patientId: convPatientId, phone: from, text: info.body });
            reminderHandled = rr.handled;
          } catch {
            // silencioso: a confirmação é um extra; o atendimento normal continua.
          }
        }

        // Runtime de IA (§11.3/§11.6): se o canal estiver em modo "ai_agent" com
        // um agente publicado, a assistente responde e pode executar ferramentas
        // reais. Best-effort: uma falha aqui nunca derruba a entrada do inbox.
        if (!campaignHandled && !reminderHandled && info.kind === "text" && info.body && convPatientId && !convAiPaused) {
          try {
            // Assinatura suspensa (Fase 7 §6): a conta está cortada. Não gastamos
            // tokens de IA nem enviamos resposta automática (agente ou chatbot de
            // menu) por um inquilino suspenso — a mensagem do paciente fica salva
            // no inbox para quando o operador reativar. Espelha o corte que o
            // layout do app faz na UI e que loadClinicBySlug faz no agendamento/
            // captação públicos; antes, só a UI era cortada e a IA/chatbot seguiam
            // respondendo e gastando por uma conta inadimplente.
            const { tenantSuspended } = await import("@/lib/entitlements");
            if (!(await tenantSuspended(channel.companyId))) {
              const agentCtx = {
                conversationId,
                patientId: convPatientId,
                patientName: convContactName,
                phone: from,
                clinicId,
                text: info.body,
                isNewConversation,
                returning: convReturning,
                clinicInfo,
              };
              const { runInboundAgent } = await import("@/lib/ai/runtime");
              const r = await runInboundAgent(channel, agentCtx);
              // Canal em modo chatbot de menu (§7.3): roda o fluxo fixo.
              if (!r.handled) {
                const { runMenuChatbot } = await import("@/lib/ai/chatbot-runtime");
                await runMenuChatbot(channel, agentCtx);
              }
            }
          } catch {
            // silencioso: o atendimento humano continua disponível na conversa.
          }
        }
      }

      // --- Recibos de entrega -------------------------------------------
      // Os recibos da Meta NAO chegam em ordem (reentrega/retry): um
      // "delivered" tardio pode chegar depois do "read". A gravacao e
      // monotonica por rank de progresso (sent<delivered<read); so avanca,
      // nunca rebaixa, para a bolha nao voltar de "Lida" para "Entregue".
      // "failed" so se aplica enquanto a mensagem ainda nao foi entregue/lida.
      const progressRank = sql`(case ${waMessages.status} when 'read' then 3 when 'delivered' then 2 when 'sent' then 1 when 'failed' then 1 else 0 end)`;
      for (const s of value.statuses ?? []) {
        if (!s.id || !s.status) continue;
        const status = ["sent", "delivered", "read", "failed"].includes(s.status) ? s.status : null;
        if (!status) continue;
        const detail = status === "failed" ? s.errors?.[0]?.message ?? s.errors?.[0]?.title ?? "Falha na entrega." : null;
        const advanceGuard =
          status === "failed"
            ? sql`${progressRank} < 2`
            : sql`${progressRank} < ${status === "read" ? 3 : status === "delivered" ? 2 : 1}`;
        const updated = await db
          .update(waMessages)
          .set({ status: status as "sent" | "delivered" | "read" | "failed", statusDetail: detail })
          .where(and(eq(waMessages.companyId, channel.companyId), eq(waMessages.providerMessageId, s.id), advanceGuard))
          .returning({ id: waMessages.id });
        if (updated.length > 0) statuses++;
      }
    }
  }

  return { messages, statuses };
}
