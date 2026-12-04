import Link from "next/link";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, waMessages } from "@/db/schema";
import { requireUser, tenantFilter } from "@/lib/guard";
import { timeAgo } from "@/lib/format";
import MessageComposer from "@/components/MessageComposer";

export default async function MensagensPage({
  searchParams,
}: {
  searchParams: Promise<{ c?: string }>;
}) {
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
        .select({
          id: waMessages.id,
          direction: waMessages.direction,
          body: waMessages.body,
          createdAt: waMessages.createdAt,
        })
        .from(waMessages)
        .innerJoin(waConversations, eq(waMessages.conversationId, waConversations.id))
        .where(
          and(
            eq(waMessages.conversationId, selectedId),
            tenantFilter(user, waConversations.companyId, waConversations.clinicId),
          ),
        )
        .orderBy(asc(waMessages.createdAt))
    : [];

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-xl font-semibold text-slate-900">Mensagens</h1>
      <p className="mt-1 text-sm text-slate-500">Inbox de WhatsApp da clínica.</p>

      <div className="mt-6 grid h-[32rem] grid-cols-1 overflow-hidden rounded-xl border border-slate-200 bg-white lg:grid-cols-3">
        {/* Lista de conversas */}
        <div className="border-r border-slate-200 lg:col-span-1">
          <ul className="divide-y divide-slate-100">
            {convs.map((cv) => {
              const active = cv.id === selectedId;
              return (
                <li key={cv.id}>
                  <Link
                    href={`/mensagens?c=${cv.id}`}
                    className={`flex items-center justify-between px-4 py-3 ${active ? "bg-slate-50" : "hover:bg-slate-50"}`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-slate-800">
                          {cv.contactName}
                        </span>
                        {cv.unread ? (
                          <span className="h-2 w-2 shrink-0 rounded-full bg-green-500" />
                        ) : null}
                      </div>
                      <div className="truncate text-xs text-slate-400">{cv.phone}</div>
                    </div>
                    <span className="ml-2 shrink-0 text-[11px] text-slate-400">
                      {timeAgo(cv.lastMessageAt)}
                    </span>
                  </Link>
                </li>
              );
            })}
            {convs.length === 0 ? (
              <li className="p-6 text-center text-sm text-slate-500">Nenhuma conversa.</li>
            ) : null}
          </ul>
        </div>

        {/* Thread */}
        <div className="flex flex-col lg:col-span-2">
          {selected ? (
            <>
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
                <div>
                  <div className="text-sm font-semibold text-slate-800">{selected.contactName}</div>
                  <div className="text-xs text-slate-400">{selected.phone}</div>
                </div>
                {selected.patientId ? (
                  <Link
                    href={`/pacientes/${selected.patientId}`}
                    className="text-xs text-slate-500 hover:text-slate-900"
                  >
                    ver ficha
                  </Link>
                ) : null}
              </div>

              <div className="flex-1 space-y-2 overflow-y-auto bg-slate-50 p-4">
                {msgs.map((m) => (
                  <div
                    key={m.id}
                    className={`flex ${m.direction === "out" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[75%] rounded-2xl px-3 py-2 text-sm ${
                        m.direction === "out"
                          ? "bg-green-600 text-white"
                          : "border border-slate-200 bg-white text-slate-700"
                      }`}
                    >
                      {m.body}
                      <div
                        className={`mt-0.5 text-[10px] ${m.direction === "out" ? "text-green-100" : "text-slate-400"}`}
                      >
                        {m.createdAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <MessageComposer conversationId={selected.id} />
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center text-sm text-slate-400">
              Selecione uma conversa.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
