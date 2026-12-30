// §5 §4.4 Entrega de avisos (servidor, NÃO "use server"). Um ponto único por onde
// todo evento notificável passa: resolve a preferência efetiva do destinatário
// (pessoal > padrão do papel > padrão do evento), respeita a criticidade (o canal
// "no app" de um evento crítico nunca é desligado) e grava a entrega no app de
// forma idempotente (chave de deduplicação por empresa+pessoa). O canal de e-mail
// passa pelo mesmo despacho, mas só entrega quando houver provedor provisionado.
import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notifications, notificationPrefs, pushSubscriptions, waConversations, clinics, users, roles, type Role } from "@/db/schema";
import { notifEvent, isCriticalFor, inQuietHours, DEFAULT_QUIET, EMAIL_DELIVERY_ENABLED, type NotifPref, type QuietHours } from "@/lib/notifications";
import { sendWebPush, pushDeliveryEnabled } from "@/lib/push";
import {
  ALL_CAPABILITIES,
  defaultCapabilitiesFor,
  sanitizeCapabilities,
  isCapability,
  hasCap,
  type Capability,
} from "@/lib/rbac";

export type EmitInput = {
  userId: string;
  companyId: string;
  clinicId?: string | null;
  event: string;
  title: string;
  body?: string | null;
  href?: string | null;
  entityType?: string | null;
  entityId?: string | null;
  dedupeKey: string;
};

async function recipientPref(
  userId: string,
  companyId: string,
  event: string,
): Promise<{ pref: NotifPref; role: string; critical: boolean; quiet: QuietHours; clinicId: string | null } | null> {
  const [u] = await db
    .select({ role: users.role, clinicId: users.clinicId, customRoleId: users.customRoleId, customCaps: roles.capabilities })
    .from(users)
    .leftJoin(roles, eq(users.customRoleId, roles.id))
    .where(and(eq(users.id, userId), eq(users.companyId, companyId), eq(users.active, true)))
    .limit(1);
  if (!u) return null;
  const ev = notifEvent(event);
  // Metade de ENFORCEMENT do §32: a tela de preferências só mostra o evento a quem
  // tem a capability dele (visibleEvents), então a entrega direta também só pode
  // alcançar quem ainda a tem. Sem isto, um evento pessoalmente dirigido (tarefa
  // atribuída/vencendo, menção, conversa atribuída) seguia entregue a quem PERDEU a
  // permissão depois — ex.: uma tarefa atribuída a uma secretária, e então o papel
  // perde tasks.view; o task_due agendado dispararia um aviso clicável para uma
  // página que agora dá 403 (shown-but-403 na central de avisos). O leque por papel
  // (emitNotificationByCap) já rechecava a cap; a entrega direta não. Eventos sem
  // cap declarada (ex.: segurança) alcançam todos, igual ao visibleEvents.
  if (ev?.cap && isCapability(ev.cap)) {
    const customCaps = u.customRoleId && u.customCaps ? u.customCaps : null;
    if (!hasCap(effectiveCaps(u.role, customCaps), ev.cap)) return null;
  }
  const [personal] = await db
    .select({ prefs: notificationPrefs.prefs, quietEnabled: notificationPrefs.quietEnabled, quietStart: notificationPrefs.quietStart, quietEnd: notificationPrefs.quietEnd })
    .from(notificationPrefs)
    .where(and(eq(notificationPrefs.companyId, companyId), eq(notificationPrefs.userId, userId)))
    .limit(1);
  const [roleDef] = await db
    .select({ prefs: notificationPrefs.prefs, quietEnabled: notificationPrefs.quietEnabled, quietStart: notificationPrefs.quietStart, quietEnd: notificationPrefs.quietEnd })
    .from(notificationPrefs)
    .where(and(eq(notificationPrefs.companyId, companyId), eq(notificationPrefs.role, u.role), isNull(notificationPrefs.userId)))
    .limit(1);
  const base = personal?.prefs?.[event] ?? roleDef?.prefs?.[event] ?? ev?.default ?? { inapp: true, email: false };
  const critical = ev ? isCriticalFor(ev, u.role) : false;
  // Horário de silêncio efetivo: pessoal > padrão do papel > sistema — a MESMA
  // precedência (e a mesma leitura de linha) que a tela de preferências resolve em
  // notifications-server.ts, para a entrega honrar exatamente o que a pessoa vê.
  const quiet: QuietHours = personal
    ? { enabled: personal.quietEnabled, start: personal.quietStart, end: personal.quietEnd }
    : roleDef
      ? { enabled: roleDef.quietEnabled, start: roleDef.quietStart, end: roleDef.quietEnd }
      : DEFAULT_QUIET;
  return { pref: { inapp: critical || base.inapp, email: base.email }, role: u.role, critical, quiet, clinicId: u.clinicId };
}

// Fuso de parede do destinatário para avaliar o horário de silêncio: a clínica do
// usuário, ou (dono/admin sem unidade) a clínica mais antiga da empresa; America/
// Sao_Paulo como piso. Só consultado quando há silêncio a aplicar (ver emitNotification).
async function recipientTimeZone(companyId: string, clinicId: string | null): Promise<string> {
  try {
    if (clinicId) {
      const [c] = await db.select({ tz: clinics.timezone }).from(clinics).where(and(eq(clinics.id, clinicId), eq(clinics.companyId, companyId))).limit(1);
      if (c?.tz) return c.tz;
    }
    const [c] = await db.select({ tz: clinics.timezone }).from(clinics).where(eq(clinics.companyId, companyId)).orderBy(asc(clinics.createdAt)).limit(1);
    return c?.tz ?? "America/Sao_Paulo";
  } catch {
    return "America/Sao_Paulo";
  }
}

// Entrega um aviso a uma pessoa. Idempotente: a mesma dedupeKey não gera dois
// avisos para a mesma pessoa. Nunca lança — uma falha de aviso não derruba a
// ação de negócio que o originou.
export async function emitNotification(input: EmitInput): Promise<void> {
  try {
    const r = await recipientPref(input.userId, input.companyId, input.event);
    if (!r) return;
    if (r.pref.inapp) {
      await db
        .insert(notifications)
        .values({
          companyId: input.companyId,
          clinicId: input.clinicId ?? null,
          userId: input.userId,
          event: input.event,
          title: input.title,
          body: input.body ?? null,
          href: input.href ?? null,
          entityType: input.entityType ?? null,
          entityId: input.entityId ?? null,
          dedupeKey: input.dedupeKey,
        })
        .onConflictDoNothing();
      // Push no celular/desktop (§13): espelha o canal no app — a pessoa recebe no
      // aparelho os mesmos avisos que recebe no app, nos dispositivos que ela ligou.
      // Só entrega quando há par VAPID provisionado e inscrições; não lança.
      // Horário de silêncio (§13): dentro da janela que a pessoa definiu NÃO disparamos
      // push no aparelho — mas o aviso no app acima SEGUE gravado (ela lê quando abrir),
      // e um evento crítico (segurança/contestação) ignora o silêncio. Sem isto, a
      // preferência "Horário de silêncio" era salva e exibida mas não surtia efeito no
      // único canal intrusivo (config falsa, §2/§79). O fuso é o de parede da clínica
      // (servidor em UTC) e só é consultado quando há silêncio ligado e evento não crítico.
      let pushOk = true;
      if (r.quiet.enabled && !r.critical) {
        const tz = await recipientTimeZone(input.companyId, input.clinicId ?? r.clinicId);
        if (inQuietHours(r.quiet, new Date(), tz)) pushOk = false;
      }
      if (pushOk) await pushFanout(input.userId, input.companyId, input);
    }
    if (r.pref.email && EMAIL_DELIVERY_ENABLED) await dispatchEmail(input);
  } catch {
    // Silencioso de propósito: o aviso é um efeito colateral, não a operação.
  }
}

// Despacho de e-mail: ponto único de integração com o provedor de envio. Enquanto
// nenhum provedor estiver provisionado não há entrega — a preferência é
// respeitada (o canal existe e pode ser ligado), mas o envio real depende de
// contratação e entra aqui sem tocar em quem chama emitNotification. Não simula
// um envio que não aconteceu.
async function dispatchEmail(_input: EmitInput): Promise<void> {
  return;
}

// Entrega Web Push a todos os dispositivos que a pessoa inscreveu. Chamado em
// paralelo ao aviso no app (mesmo gate pref.inapp). Inscrições expiradas (gone:
// 404/410 do serviço de push) são removidas, para a tabela não acumular lixo e a
// próxima tentativa não falhar de novo. Nunca lança: o push é efeito colateral.
async function pushFanout(userId: string, companyId: string, input: EmitInput): Promise<void> {
  try {
    if (!pushDeliveryEnabled()) return;
    const subs = await db
      .select({ id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint, p256dh: pushSubscriptions.p256dh, auth: pushSubscriptions.auth })
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.companyId, companyId)));
    if (subs.length === 0) return;
    const payload = {
      title: input.title,
      body: input.body ?? "",
      url: input.href ?? "/",
      tag: input.dedupeKey,
    };
    const results = await Promise.all(
      subs.map((s) =>
        sendWebPush({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload).then((r) => ({ id: s.id, r })),
      ),
    );
    const goneIds = results.filter((x) => !x.r.ok && x.r.gone).map((x) => x.id);
    if (goneIds.length) {
      for (const id of goneIds) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, id));
      }
    }
  } catch {
    // Silencioso de propósito: o push é um efeito colateral, não a operação.
  }
}

// Resolve o conjunto efetivo de permissões de um usuário — gêmeo de
// resolveCapabilities (auth.ts): owner tem tudo; um papel personalizado vale
// exatamente sua lista (sanitizada); senão a matriz padrão do papel-base. Vive
// aqui para o leque de destinatários não depender do módulo de sessão.
function effectiveCaps(role: Role, customCaps: string[] | null): Capability[] {
  if (role === "owner") return ALL_CAPABILITIES;
  if (customCaps) return sanitizeCapabilities(customCaps);
  return defaultCapabilitiesFor(role);
}

// Aviso de "nova mensagem recebida" (§13) ao responsável ATUAL da conversa. Os
// handlers de entrada (WhatsApp/e-mail/Instagram) não carregam o responsável de
// uma conversa já existente (o resolver só devolve o assignee de conversas novas,
// que já recebem o aviso "new_conversation"); então aqui buscamos o responsável
// atual pela conversa (uma leitura por PK, barata) e avisamos. Só dispara quando
// há um responsável humano (conversa atribuída) — conversas só de IA/sem dono
// ficam sem assignee e não geram ruído. Dedupe por mensagem (não por conversa),
// então cada nova mensagem avisa uma vez. emitNotification recheca inbox.view do
// destinatário e nunca lança: o aviso é efeito colateral da entrada.
export async function notifyNewInboundMessage(input: {
  companyId: string;
  conversationId: string;
  messageId: string;
  contactName?: string | null;
}): Promise<void> {
  try {
    const [c] = await db
      .select({ assigneeId: waConversations.assigneeId, contactName: waConversations.contactName, clinicId: waConversations.clinicId })
      .from(waConversations)
      .where(and(eq(waConversations.id, input.conversationId), eq(waConversations.companyId, input.companyId)))
      .limit(1);
    if (!c?.assigneeId) return;
    await emitNotification({
      userId: c.assigneeId,
      companyId: input.companyId,
      clinicId: c.clinicId ?? null,
      event: "new_message",
      title: "Nova mensagem recebida",
      body: input.contactName ?? c.contactName ?? null,
      href: `/mensagens?c=${input.conversationId}`,
      entityType: "conversation",
      entityId: input.conversationId,
      dedupeKey: `new_message:${input.messageId}`,
    });
  } catch {
    // Silencioso de propósito: o aviso é um efeito colateral, não a operação.
  }
}

export type FanoutInput = Omit<EmitInput, "userId"> & { companyId: string };

// Entrega um aviso a TODA pessoa ativa da empresa cuja permissão EFETIVA inclui a
// capability registrada do evento. É a entrega dos eventos de audiência por papel
// (appointment_request / payment_received / dispute): a capability declarada no
// catálogo (notifications.ts) É a audiência. Escopo de unidade: quem não tem
// unidade (visão de empresa, ex. dono) sempre recebe; quem tem unidade só recebe
// quando o evento é da sua unidade. Cada destinatário passa pelo emitNotification
// idempotente (o índice único inclui o userId, então a mesma dedupeKey vale por
// pessoa). Nunca lança: o aviso é efeito colateral.
export async function emitNotificationByCap(input: FanoutInput): Promise<void> {
  try {
    const ev = notifEvent(input.event);
    const cap = ev?.cap;
    // Um evento sem capability declarada não tem audiência por papel definida —
    // nada a fazer aqui (evita um leque para a empresa inteira por engano).
    if (!cap || !isCapability(cap)) return;
    const rows = await db
      .select({
        id: users.id,
        role: users.role,
        clinicId: users.clinicId,
        customRoleId: users.customRoleId,
        customCaps: roles.capabilities,
      })
      .from(users)
      .leftJoin(roles, eq(users.customRoleId, roles.id))
      .where(and(eq(users.companyId, input.companyId), eq(users.active, true)));
    for (const u of rows) {
      if (input.clinicId && u.clinicId && u.clinicId !== input.clinicId) continue;
      const customCaps = u.customRoleId && u.customCaps ? u.customCaps : null;
      if (!hasCap(effectiveCaps(u.role, customCaps), cap)) continue;
      await emitNotification({
        userId: u.id,
        companyId: input.companyId,
        clinicId: input.clinicId ?? null,
        event: input.event,
        title: input.title,
        body: input.body ?? null,
        href: input.href ?? null,
        entityType: input.entityType ?? null,
        entityId: input.entityId ?? null,
        dedupeKey: input.dedupeKey,
      });
    }
  } catch {
    // Silencioso de propósito: o aviso é um efeito colateral, não a operação.
  }
}
