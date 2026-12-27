// §5 §4.4 Entrega de avisos (servidor, NÃO "use server"). Um ponto único por onde
// todo evento notificável passa: resolve a preferência efetiva do destinatário
// (pessoal > padrão do papel > padrão do evento), respeita a criticidade (o canal
// "no app" de um evento crítico nunca é desligado) e grava a entrega no app de
// forma idempotente (chave de deduplicação por empresa+pessoa). O canal de e-mail
// passa pelo mesmo despacho, mas só entrega quando houver provedor provisionado.
import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notifications, notificationPrefs, users, roles, type Role } from "@/db/schema";
import { notifEvent, isCriticalFor, type NotifPref } from "@/lib/notifications";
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
): Promise<{ pref: NotifPref; role: string } | null> {
  const [u] = await db
    .select({ role: users.role })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.companyId, companyId), eq(users.active, true)))
    .limit(1);
  if (!u) return null;
  const ev = notifEvent(event);
  const [personal] = await db
    .select({ prefs: notificationPrefs.prefs })
    .from(notificationPrefs)
    .where(and(eq(notificationPrefs.companyId, companyId), eq(notificationPrefs.userId, userId)))
    .limit(1);
  const [roleDef] = await db
    .select({ prefs: notificationPrefs.prefs })
    .from(notificationPrefs)
    .where(and(eq(notificationPrefs.companyId, companyId), eq(notificationPrefs.role, u.role), isNull(notificationPrefs.userId)))
    .limit(1);
  const base = personal?.prefs?.[event] ?? roleDef?.prefs?.[event] ?? ev?.default ?? { inapp: true, email: false };
  const critical = ev ? isCriticalFor(ev, u.role) : false;
  return { pref: { inapp: critical || base.inapp, email: base.email }, role: u.role };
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
    }
    if (r.pref.email) await dispatchEmail(input);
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

// Resolve o conjunto efetivo de permissões de um usuário — gêmeo de
// resolveCapabilities (auth.ts): owner tem tudo; um papel personalizado vale
// exatamente sua lista (sanitizada); senão a matriz padrão do papel-base. Vive
// aqui para o leque de destinatários não depender do módulo de sessão.
function effectiveCaps(role: Role, customCaps: string[] | null): Capability[] {
  if (role === "owner") return ALL_CAPABILITIES;
  if (customCaps) return sanitizeCapabilities(customCaps);
  return defaultCapabilitiesFor(role);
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
