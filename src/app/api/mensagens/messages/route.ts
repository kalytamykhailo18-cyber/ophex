import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { hasCap } from "@/lib/rbac";
import { logAudit } from "@/lib/audit";
import { loadAfter, loadBefore, loadLatest } from "@/lib/chat";

// Live/history feed for a single conversation.
//   ?conversationId=..            -> newest page (oldest-first) + hasMore
//   ?conversationId=..&before=ISO -> older page before that time + hasMore
//   ?conversationId=..&after=ISO  -> everything newer than that time (poll)
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  if (!hasCap(user.capabilities, "inbox.view")) {
    await logAudit(user, {
      action: "access.denied",
      targetType: "capability",
      targetLabel: "inbox.view",
      detail: "Tentou carregar mensagens sem permissão.",
    });
    return NextResponse.json({ error: "Acesso negado." }, { status: 403 });
  }

  const url = new URL(req.url);
  const conversationId = url.searchParams.get("conversationId") ?? "";
  const beforeRaw = url.searchParams.get("before");
  const afterRaw = url.searchParams.get("after");

  if (!conversationId) return NextResponse.json({ error: "Conversa ausente." }, { status: 400 });

  const parseDate = (raw: string | null) => {
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? undefined : d;
  };

  const after = parseDate(afterRaw);
  const before = parseDate(beforeRaw);
  if (after === undefined || before === undefined) {
    return NextResponse.json({ error: "Data inválida." }, { status: 400 });
  }

  const payload = after
    ? await loadAfter(user, conversationId, after)
    : before
      ? await loadBefore(user, conversationId, before)
      : await loadLatest(user, conversationId);

  // No caching: this is live data, and nginx should not buffer it.
  return NextResponse.json(payload, {
    headers: { "Cache-Control": "no-store" },
  });
}
