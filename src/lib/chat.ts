import { and, asc, desc, eq, gt, lt } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, waMessages } from "@/db/schema";
import { tenantFilter } from "@/lib/guard";
import type { CurrentUser } from "@/lib/auth";

// How many messages a page of history holds (initial load and each scroll-up).
export const CHAT_PAGE = 30;

export type ChatMsg = {
  id: string;
  direction: "in" | "out";
  kind: "text" | "image" | "audio" | "document";
  body: string;
  mediaUrl: string | null;
  mediaType: string | null;
  fileName: string | null;
  status: "queued" | "sent" | "delivered" | "read" | "failed";
  statusDetail: string | null;
  createdAt: Date;
};

// A conversation is only reachable if it belongs to the user's tenant scope.
export async function conversationInScope(user: CurrentUser, conversationId: string): Promise<boolean> {
  if (!conversationId) return false;
  const rows = await db
    .select({ id: waConversations.id })
    .from(waConversations)
    .where(
      and(
        eq(waConversations.id, conversationId),
        tenantFilter(user, waConversations.companyId, waConversations.clinicId),
      ),
    )
    .limit(1);
  return Boolean(rows[0]);
}

function selectMessages() {
  return db
    .select({
      id: waMessages.id,
      direction: waMessages.direction,
      kind: waMessages.kind,
      body: waMessages.body,
      mediaUrl: waMessages.mediaUrl,
      mediaType: waMessages.mediaType,
      fileName: waMessages.fileName,
      status: waMessages.status,
      statusDetail: waMessages.statusDetail,
      createdAt: waMessages.createdAt,
    })
    .from(waMessages);
}

// The newest page of a conversation, oldest-first, plus whether older messages exist.
export async function loadLatest(
  user: CurrentUser,
  conversationId: string,
): Promise<{ messages: ChatMsg[]; hasMore: boolean }> {
  if (!(await conversationInScope(user, conversationId))) return { messages: [], hasMore: false };
  const rows = await selectMessages()
    .where(eq(waMessages.conversationId, conversationId))
    .orderBy(desc(waMessages.createdAt))
    .limit(CHAT_PAGE + 1);
  const hasMore = rows.length > CHAT_PAGE;
  const messages = rows.slice(0, CHAT_PAGE).reverse();
  return { messages, hasMore };
}

// The page of history strictly older than `before`, oldest-first, plus hasMore.
export async function loadBefore(
  user: CurrentUser,
  conversationId: string,
  before: Date,
): Promise<{ messages: ChatMsg[]; hasMore: boolean }> {
  if (!(await conversationInScope(user, conversationId))) return { messages: [], hasMore: false };
  const rows = await selectMessages()
    .where(and(eq(waMessages.conversationId, conversationId), lt(waMessages.createdAt, before)))
    .orderBy(desc(waMessages.createdAt))
    .limit(CHAT_PAGE + 1);
  const hasMore = rows.length > CHAT_PAGE;
  const messages = rows.slice(0, CHAT_PAGE).reverse();
  return { messages, hasMore };
}

// Everything newer than `after` (used by the live poll), oldest-first.
export async function loadAfter(
  user: CurrentUser,
  conversationId: string,
  after: Date,
): Promise<{ messages: ChatMsg[] }> {
  if (!(await conversationInScope(user, conversationId))) return { messages: [] };
  const rows = await selectMessages()
    .where(and(eq(waMessages.conversationId, conversationId), gt(waMessages.createdAt, after)))
    .orderBy(asc(waMessages.createdAt))
    .limit(200);
  return { messages: rows };
}
