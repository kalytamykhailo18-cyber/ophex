import Link from "next/link";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, patients } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { loadLatest } from "@/lib/chat";
import { timeAgo } from "@/lib/format";
import ConversationView from "@/components/mensagens/ConversationView";
import InboxLive from "@/components/mensagens/InboxLive";
import PageHeader from "@/components/PageHeader";
import { IconMessage, IconUsers, IconChevron } from "@/components/icons";

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export default async function MensagensPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const user = await requireUser();
  await requireCap(user, "inbox.view");

  const convs = await db
    .select({
      id: waConversations.id,
      contactName: waConversations.contactName,
      phone: waConversations.phone,
      lastMessageAt: waConversations.lastMessageAt,
      unread: waConversations.unread,
      patientId: waConversations.patientId,
    })
    .from(waConversations)
    .where(tenantFilter(user, waConversations.companyId, waConversations.clinicId))
    .orderBy(desc(waConversations.lastMessageAt));

  // A conversation is explicitly open only when ?c points at a real one. On mobile
  // this toggles between the list view and the thread view (two-screen pattern);
  // on desktop both panes are always shown and the thread defaults to the first.
  const hasSelection = Boolean(c && convs.some((x) => x.id === c));
  const selectedId = hasSelection ? c : convs[0]?.id;
  const selected = convs.find((x) => x.id === selectedId);

  const { messages: msgs, hasMore } = selectedId
    ? await loadLatest(user, selectedId)
    : { messages: [], hasMore: false };

  // Consentimento LGPD do contato vinculado: se retirado, o envio é bloqueado.
  let blocked: string | null = null;
  if (selected?.patientId) {
    const pc = await db
      .select({ consent: patients.consentStatus })
      .from(patients)
      .where(and(eq(patients.id, selected.patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
      .limit(1);
    if (pc[0]?.consent === "withdrawn") {
      blocked = "Este contato retirou o consentimento. Envios estão bloqueados.";
    }
  }

  return (
    <div>
      <InboxLive />

      <div className="hidden lg:block">
        <PageHeader title="Mensagens" subtitle="Inbox de WhatsApp da clínica." />
      </div>

      <div className="flex h-[calc(100dvh-6.25rem)] min-h-[28rem] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-card)] lg:h-[calc(100dvh-9rem)] lg:flex-row">
        {/* Conversas */}
        <div
          className={`${
            hasSelection ? "hidden" : "flex"
          } min-w-0 flex-1 flex-col lg:flex lg:w-[21rem] lg:flex-none lg:border-r lg:border-line`}
        >
          <div className="border-b border-line px-4 py-3 text-[11px] font-semibold uppercase tracking-wide text-faint">
            Conversas
          </div>
          <ul className="flex-1 overflow-y-auto">
            {convs.map((cv) => {
              const active = cv.id === selectedId;
              // Highlight the open conversation. When nothing is explicitly open
              // (mobile list view) don't highlight on mobile, but still mark the
              // default thread on desktop where it is shown side by side.
              const activeCls = active
                ? hasSelection
                  ? "border-brand bg-brand-50"
                  : "border-transparent lg:border-brand lg:bg-brand-50"
                : "border-transparent hover:bg-surface-2 active:bg-surface-2";
              return (
                <li key={cv.id}>
                  <Link
                    href={`/mensagens?c=${cv.id}`}
                    className={`flex items-center gap-3 border-l-2 px-4 py-3.5 transition-colors lg:py-3 ${activeCls}`}
                  >
                    <span className="avatar">{initials(cv.contactName)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-ink">{cv.contactName}</span>
                        {cv.unread ? <span className="h-2 w-2 shrink-0 rounded-full bg-wa" /> : null}
                      </div>
                      <div className="truncate text-xs text-faint">{cv.phone}</div>
                    </div>
                    <span className="shrink-0 text-[11px] text-faint">{timeAgo(cv.lastMessageAt)}</span>
                  </Link>
                </li>
              );
            })}
            {convs.length === 0 ? (
              <li className="p-6 text-center text-sm text-muted">Nenhuma conversa.</li>
            ) : null}
          </ul>
        </div>

        {/* Thread */}
        <div
          className={`${
            hasSelection ? "flex" : "hidden"
          } min-h-0 min-w-0 flex-1 flex-col lg:flex`}
        >
          {selected ? (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5 lg:px-5 lg:py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Link
                    href="/mensagens"
                    aria-label="Voltar para conversas"
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 lg:hidden"
                  >
                    <IconChevron className="h-5 w-5 rotate-180" />
                  </Link>
                  <span className="avatar shrink-0">{initials(selected.contactName)}</span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-ink">{selected.contactName}</div>
                    <div className="truncate text-xs text-faint">{selected.phone}</div>
                  </div>
                </div>
                {selected.patientId ? (
                  <Link href={`/pacientes/${selected.patientId}`} className="btn btn-sm btn-outline shrink-0">
                    <IconUsers className="h-4 w-4" /> <span className="hidden sm:inline">Ver ficha</span>
                  </Link>
                ) : null}
              </div>

              <ConversationView
                key={selected.id}
                conversationId={selected.id}
                initialMessages={msgs}
                initialHasMore={hasMore}
                blocked={blocked}
              />
            </>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center text-center">
              <IconMessage className="mb-2 h-7 w-7 text-faint" />
              <p className="text-sm text-muted">Selecione uma conversa.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
