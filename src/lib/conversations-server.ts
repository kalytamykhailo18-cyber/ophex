import "server-only";
import { and, asc, desc, eq, exists, ilike, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, waConversationNotes, waConversationTags, waMessages, tags } from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import { likeContains } from "@/lib/sql-like";
import type { CurrentUser } from "@/lib/auth";
import type { SQL } from "drizzle-orm";

export type ConvNote = { id: string; authorName: string; body: string; createdAt: Date };
export type ConvTag = { id: string; name: string; color: string };

// Notas internas de uma conversa (§2.6), mais antigas primeiro.
export async function conversationNotes(user: CurrentUser, conversationId: string): Promise<ConvNote[]> {
  return db
    .select({ id: waConversationNotes.id, authorName: waConversationNotes.authorName, body: waConversationNotes.body, createdAt: waConversationNotes.createdAt })
    .from(waConversationNotes)
    .where(and(eq(waConversationNotes.conversationId, conversationId), eq(waConversationNotes.companyId, user.companyId)))
    .orderBy(asc(waConversationNotes.createdAt));
}

// Etiquetas aplicadas a cada conversa da lista (mapa convId -> tags).
export async function tagsForConversations(user: CurrentUser, conversationIds: string[]): Promise<Map<string, ConvTag[]>> {
  const map = new Map<string, ConvTag[]>();
  if (conversationIds.length === 0) return map;
  const rows = await db
    .select({ conversationId: waConversationTags.conversationId, id: tags.id, name: tags.name, color: tags.color })
    .from(waConversationTags)
    .innerJoin(tags, eq(waConversationTags.tagId, tags.id))
    .where(and(eq(waConversationTags.companyId, user.companyId), inArray(waConversationTags.conversationId, conversationIds)))
    .orderBy(asc(tags.name));
  for (const r of rows) {
    const list = map.get(r.conversationId) ?? [];
    list.push({ id: r.id, name: r.name, color: r.color });
    map.set(r.conversationId, list);
  }
  return map;
}

// Todas as etiquetas da empresa (para o editor e o filtro).
export async function listCompanyTags(user: CurrentUser): Promise<ConvTag[]> {
  return db
    .select({ id: tags.id, name: tags.name, color: tags.color })
    .from(tags)
    .where(eq(tags.companyId, user.companyId))
    .orderBy(asc(tags.name));
}

export type InboxQuery = {
  filter: "all" | "unassigned" | "mine" | "unread" | "resolved" | "snoozed";
  q?: string;
  tagId?: string;
  // Teto de conversas carregadas no painel (as mais recentes). A busca e os
  // filtros alcançam as mais antigas. Sem valor, não limita.
  limit?: number;
};

// Lista de conversas do inbox com busca e filtros (§2.1/§2.4/§2.5).
export async function listInboxConversations(user: CurrentUser, query: InboxQuery) {
  const scope = tenantFilter(user, waConversations.companyId, waConversations.clinicId);
  const conds: (SQL | undefined)[] = [scope];

  if (query.filter === "unassigned") conds.push(sql`${waConversations.assigneeId} is null`);
  else if (query.filter === "mine") conds.push(eq(waConversations.assigneeId, user.id));
  else if (query.filter === "unread") conds.push(eq(waConversations.unread, true));
  else if (query.filter === "resolved") conds.push(eq(waConversations.status, "resolved"));

  // Adiadas (§2b "snooze"): no filtro "snoozed" mostra só as adiadas ainda no
  // futuro; em qualquer outro filtro, some as adiadas (elas reaparecem sozinhas
  // quando o prazo passa — snoozed_until <= agora conta como não adiada).
  if (query.filter === "snoozed") conds.push(sql`${waConversations.snoozedUntil} is not null and ${waConversations.snoozedUntil} > now()`);
  else conds.push(sql`(${waConversations.snoozedUntil} is null or ${waConversations.snoozedUntil} <= now())`);

  if (query.tagId) {
    conds.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(waConversationTags)
          .where(and(eq(waConversationTags.conversationId, waConversations.id), eq(waConversationTags.tagId, query.tagId))),
      ),
    );
  }

  const q = query.q?.trim();
  if (q) {
    const like = likeContains(q);
    conds.push(
      or(
        ilike(waConversations.contactName, like),
        ilike(waConversations.phone, like),
        exists(
          db
            .select({ one: sql`1` })
            .from(waMessages)
            .where(and(eq(waMessages.conversationId, waConversations.id), ilike(waMessages.body, like))),
        ),
      ),
    );
  }

  const qb = db
    .select({
      id: waConversations.id,
      contactName: waConversations.contactName,
      phone: waConversations.phone,
      platform: waConversations.platform,
      externalId: waConversations.externalId,
      lastMessageAt: waConversations.lastMessageAt,
      unread: waConversations.unread,
      status: waConversations.status,
      windowExpiresAt: waConversations.windowExpiresAt,
      patientId: waConversations.patientId,
      assigneeId: waConversations.assigneeId,
      assignedTeamId: waConversations.assignedTeamId,
      channelId: waConversations.channelId,
      aiPaused: waConversations.aiPaused,
      snoozedUntil: waConversations.snoozedUntil,
    })
    .from(waConversations)
    .where(and(...conds.filter(Boolean) as SQL[]))
    .orderBy(desc(waConversations.lastMessageAt));
  return query.limit ? qb.limit(query.limit) : qb;
}
