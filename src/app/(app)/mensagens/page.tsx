import Link from "next/link";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, waMessages } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { timeAgo } from "@/lib/format";
import MessageComposer from "@/components/MessageComposer";
import PageHeader from "@/components/PageHeader";
import { IconMessage, IconUsers } from "@/components/icons";

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

export default async function MensagensPage({ searchParams }: { searchParams: Promise<{ c?: string }> }) {
  const { c } = await searchParams;
  const user = await requireUser();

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

  const selectedId = c && convs.some((x) => x.id === c) ? c : convs[0]?.id;
  const selected = convs.find((x) => x.id === selectedId);

  const msgs = selectedId
    ? await db
        .select({ id: waMessages.id, direction: waMessages.direction, body: waMessages.body, createdAt: waMessages.createdAt })
        .from(waMessages)
        .innerJoin(waConversations, eq(waMessages.conversationId, waConversations.id))
        .where(and(eq(waMessages.conversationId, selectedId), tenantFilter(user, waConversations.companyId, waConversations.clinicId)))
        .orderBy(asc(waMessages.createdAt))
    : [];

  return (
    <div>
      <PageHeader title="Mensagens" subtitle="Inbox de WhatsApp da clínica." />

      <div className="grid h-[34rem] grid-cols-1 overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-card)] lg:grid-cols-3">
        {/* Conversas */}
        <div className="flex flex-col border-b border-line lg:border-b-0 lg:border-r">
          <div className="border-b border-line px-4 py-3 text-[11px] font-semibold uppercase tracking-wide text-faint">
            Conversas
          </div>
          <ul className="flex-1 overflow-y-auto">
            {convs.map((cv) => {
              const active = cv.id === selectedId;
              return (
                <li key={cv.id}>
                  <Link
                    href={`/mensagens?c=${cv.id}`}
                    className={`flex items-center gap-3 border-l-2 px-4 py-3 transition-colors ${
                      active ? "border-brand bg-brand-50" : "border-transparent hover:bg-surface-2"
                    }`}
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
        <div className="flex min-h-0 flex-col lg:col-span-2">
          {selected ? (
            <>
              <div className="flex items-center justify-between border-b border-line px-5 py-3">
                <div className="flex items-center gap-3">
                  <span className="avatar">{initials(selected.contactName)}</span>
                  <div>
                    <div className="text-sm font-semibold text-ink">{selected.contactName}</div>
                    <div className="text-xs text-faint">{selected.phone}</div>
                  </div>
                </div>
                {selected.patientId ? (
                  <Link href={`/pacientes/${selected.patientId}`} className="btn btn-sm btn-outline">
                    <IconUsers className="h-4 w-4" /> Ver ficha
                  </Link>
                ) : null}
              </div>

              <div
                className="flex-1 space-y-2 overflow-y-auto p-5"
                style={{ background: "linear-gradient(180deg,#f4f6fb,#eef2f8)" }}
              >
                {msgs.map((m) => (
                  <div key={m.id} className={`flex ${m.direction === "out" ? "justify-end" : "justify-start"}`}>
                    <div
                      className={`max-w-[75%] rounded-2xl px-3.5 py-2 text-sm shadow-[var(--shadow-card)] ${
                        m.direction === "out"
                          ? "rounded-br-sm bg-wa text-white"
                          : "rounded-bl-sm border border-line bg-surface text-ink"
                      }`}
                    >
                      {m.body}
                      <div className={`mt-0.5 text-right text-[10px] ${m.direction === "out" ? "text-white/70" : "text-faint"}`}>
                        {m.createdAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <MessageComposer conversationId={selected.id} />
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
