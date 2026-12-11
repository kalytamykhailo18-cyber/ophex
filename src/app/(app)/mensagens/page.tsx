import Link from "next/link";
import { and, asc, eq, gte } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, patients, companies, appointments, aiChannelAssignments } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { loadLatest } from "@/lib/chat";
import { listReplies } from "@/lib/quick-replies-server";
import { renderReply } from "@/lib/quick-replies";
import { listApprovedTemplates } from "@/lib/whatsapp/templates";
import { windowOpen } from "@/lib/whatsapp/window";
import { listInboxConversations, tagsForConversations, listCompanyTags, conversationNotes, type InboxQuery } from "@/lib/conversations-server";
import { setConversationStatus, addConversationNote, tagConversation, untagConversation, assignConversationTeam, routeConversationToChannel, takeOverConversation, handBackToAgent } from "@/lib/actions/conversations";
import { listChannels } from "@/lib/whatsapp/channels";
import { teams } from "@/db/schema";
import { timeAgo } from "@/lib/format";
import { eligibleAssignees, assigneeNames } from "@/lib/assignment-server";
import { assignConversation } from "@/lib/actions/assignment";
import ConversationView from "@/components/mensagens/ConversationView";
import InboxLive from "@/components/mensagens/InboxLive";
import PageHeader from "@/components/PageHeader";
import { IconMessage, IconUsers, IconChevron, IconPlus } from "@/components/icons";

type InboxFilter = InboxQuery["filter"];
const FILTERS: { key: InboxFilter; label: string }[] = [
  { key: "all", label: "Todas" },
  { key: "unread", label: "Não lidas" },
  { key: "unassigned", label: "Sem responsável" },
  { key: "mine", label: "Minhas" },
  { key: "resolved", label: "Resolvidas" },
];

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

// Rótulo do canal (Fase 7 §1): o inbox reúne WhatsApp, Instagram e e-mail.
function platformLabel(pf: string): string {
  return pf === "instagram" ? "Instagram" : pf === "email" ? "E-mail" : "WhatsApp";
}
// Subtítulo da conversa: telefone no WhatsApp, @usuário/endereço no canal externo.
function convSubtitle(cv: { platform: string; phone: string | null; externalId: string | null }): string {
  if (cv.platform === "instagram") return "Instagram Direct";
  if (cv.platform === "email") return cv.externalId ?? "E-mail";
  return cv.phone ?? "";
}

export default async function MensagensPage({ searchParams }: { searchParams: Promise<{ c?: string; filter?: string; q?: string; tag?: string; saved?: string; err?: string }> }) {
  const { c, filter: filterRaw, q: qRaw, tag: tagRaw, saved, err } = await searchParams;
  const user = await requireUser();
  await requireCap(user, "inbox.view");

  const filter: InboxFilter = (["unassigned", "mine", "unread", "resolved"] as string[]).includes(filterRaw ?? "") ? (filterRaw as InboxFilter) : "all";
  const q = (qRaw ?? "").trim();
  const tagId = tagRaw || undefined;

  const [convs, allTags, teamList, allChannels] = await Promise.all([
    listInboxConversations(user, { filter, q, tagId }),
    listCompanyTags(user),
    db.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.companyId, user.companyId)).orderBy(asc(teams.name)),
    listChannels(user),
  ]);
  const connectedChannels = allChannels.filter((ch) => ch.status === "connected");

  const [eligible, nameMap, rowTags] = await Promise.all([
    eligibleAssignees(user.companyId),
    assigneeNames(user.companyId, convs.map((x) => x.assigneeId).filter((x): x is string => Boolean(x))),
    tagsForConversations(user, convs.map((x) => x.id)),
  ]);

  // Preserva busca/etiqueta ao trocar de filtro, e vice-versa.
  const hrefWith = (over: { filter?: InboxFilter; q?: string; tag?: string }) => {
    const p = new URLSearchParams();
    const f = over.filter ?? filter;
    const qq = over.q ?? q;
    const tg = over.tag ?? tagId ?? "";
    if (f !== "all") p.set("filter", f);
    if (qq) p.set("q", qq);
    if (tg) p.set("tag", tg);
    const s = p.toString();
    return s ? `/mensagens?${s}` : "/mensagens";
  };
  // Link para abrir uma conversa, com `c` primeiro para preservar o prefixo
  // /mensagens?c= (contexto de filtro/busca vem depois).
  const convHref = (id: string) => {
    const p = new URLSearchParams();
    if (filter !== "all") p.set("filter", filter);
    if (q) p.set("q", q);
    if (tagId) p.set("tag", tagId);
    const rest = p.toString();
    return `/mensagens?c=${id}${rest ? `&${rest}` : ""}`;
  };

  const hasSelection = Boolean(c && convs.some((x) => x.id === c));
  const selectedId = hasSelection ? c : convs[0]?.id;
  const selected = convs.find((x) => x.id === selectedId);

  const { messages: msgs, hasMore } = selectedId ? await loadLatest(user, selectedId) : { messages: [], hasMore: false };

  // Consentimento LGPD do contato vinculado: se retirado, o envio é bloqueado.
  let blocked: string | null = null;
  if (selected?.patientId) {
    const pc = await db
      .select({ consent: patients.consentStatus })
      .from(patients)
      .where(and(eq(patients.id, selected.patientId), tenantFilter(user, patients.companyId, patients.clinicId)))
      .limit(1);
    if (pc[0]?.consent === "withdrawn") blocked = "Este contato retirou o consentimento. Envios estão bloqueados.";
  }

  // Respostas rápidas (§14.9) com variáveis já preenchidas para este contato.
  let quickReplies: { id: string; shortcut: string; title: string | null; text: string }[] = [];
  let notes: Awaited<ReturnType<typeof conversationNotes>> = [];
  const selectedTags = selected ? rowTags.get(selected.id) ?? [] : [];
  if (selected) {
    const [raws, coRows, loadedNotes] = await Promise.all([
      listReplies(user, {}),
      db.select({ name: companies.name }).from(companies).where(eq(companies.id, user.companyId)).limit(1),
      conversationNotes(user, selected.id),
    ]);
    notes = loadedNotes;
    let proximaConsulta: string | undefined;
    if (selected.patientId) {
      const [appt] = await db
        .select({ startsAt: appointments.startsAt })
        .from(appointments)
        .where(and(eq(appointments.patientId, selected.patientId), gte(appointments.startsAt, new Date()), tenantFilter(user, appointments.companyId, appointments.clinicId)))
        .orderBy(asc(appointments.startsAt))
        .limit(1);
      if (appt) proximaConsulta = appt.startsAt.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
    }
    const ctx = { nome: selected.contactName, clinica: coRows[0]?.name, proximaConsulta };
    quickReplies = raws.map((r) => ({ id: r.id, shortcut: r.shortcut, title: r.title, text: renderReply(r.body, ctx) }));
  }

  // Janela de atendimento de 24h (§1.5). Só o WhatsApp tem essa regra da Meta; os
  // canais extras (Instagram §1.1, E-mail §1.2) não usam modelos de 24h, então o
  // campo fica sempre livre.
  const isExternalChannel = !!selected && selected.platform !== "whatsapp";
  const isWindowOpen = isExternalChannel || windowOpen(selected?.windowExpiresAt ?? null);

  // §6.3 — a empresa tem um agente de IA atendendo o WhatsApp? Só então faz
  // sentido mostrar "assumir/devolver" na conversa (canal humano não tem IA).
  let aiActiveOnChannel = false;
  if (selected) {
    const asg = await db
      .select({ b: aiChannelAssignments.businessMode, a: aiChannelAssignments.afterMode })
      .from(aiChannelAssignments)
      .where(and(eq(aiChannelAssignments.companyId, user.companyId), eq(aiChannelAssignments.channel, "whatsapp")))
      .limit(1);
    aiActiveOnChannel = !!asg[0] && (asg[0].b === "ai_agent" || asg[0].a === "ai_agent");
  }
  let templates: { id: string; name: string; bodyText: string }[] = [];
  if (selected && !isWindowOpen && !blocked) {
    const tpls = await listApprovedTemplates(user);
    templates = tpls.map((t) => ({ id: t.id, name: t.name, bodyText: t.bodyText }));
  }

  const availableTags = selected ? allTags.filter((t) => !selectedTags.some((s) => s.id === t.id)) : [];

  return (
    <div>
      <InboxLive />

      {saved === "responsavel" && <div className="mb-3 rounded-lg bg-green-50 p-2 text-sm text-green-800" data-saved>Responsável atualizado.</div>}
      {saved === "lead" && <div className="mb-3 rounded-lg bg-green-50 p-2 text-sm text-green-800" data-saved>Novo contato registrado e distribuído.</div>}
      {err === "responsavel" && <div className="mb-3 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">Responsável inválido.</div>}

      <div className="hidden lg:block">
        <PageHeader title="Mensagens" subtitle="Inbox de WhatsApp da clínica.">
          <Link href="/configuracoes/respostas" className="btn btn-sm btn-outline">Respostas rápidas</Link>
        </PageHeader>
      </div>

      <div className="flex h-[calc(100dvh-6.25rem)] min-h-[28rem] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-card)] lg:h-[calc(100dvh-9rem)] lg:flex-row">
        {/* Conversas */}
        <div className={`${hasSelection ? "hidden" : "flex"} min-w-0 flex-1 flex-col lg:flex lg:w-[21rem] lg:flex-none lg:border-r lg:border-line`}>
          <div className="border-b border-line px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-faint">Conversas</span>
              <Link href="/mensagens/novo" className="btn btn-xs btn-outline" data-new-lead>
                <IconPlus className="h-3.5 w-3.5" /> Novo contato
              </Link>
            </div>
            {/* Busca por nome, telefone ou conteúdo (§2.5) */}
            <form method="get" className="mt-2" data-search-form>
              {filter !== "all" ? <input type="hidden" name="filter" value={filter} /> : null}
              {tagId ? <input type="hidden" name="tag" value={tagId} /> : null}
              <input name="q" defaultValue={q} placeholder="Buscar nome, telefone ou mensagem" className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand" />
            </form>
            {/* Filtros (§2.4) */}
            <div className="mt-2 flex flex-wrap gap-1 text-xs" data-inbox-filters>
              {FILTERS.map((f) => (
                <Link key={f.key} href={hrefWith({ filter: f.key })} data-filter={f.key} className={`rounded px-2 py-1 ${filter === f.key ? "bg-brand-50 font-semibold text-brand" : "text-muted hover:bg-surface-2"}`}>
                  {f.label}
                </Link>
              ))}
            </div>
            {/* Filtro por etiqueta (§2.4) */}
            {allTags.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-center gap-1 text-[11px]" data-tag-filters>
                <span className="text-faint">Etiqueta:</span>
                <Link href={hrefWith({ tag: "" })} className={`rounded px-2 py-0.5 ${!tagId ? "bg-brand-50 font-semibold text-brand" : "text-muted hover:bg-surface-2"}`}>todas</Link>
                {allTags.map((t) => (
                  <Link key={t.id} href={hrefWith({ tag: t.id })} data-tag-filter={t.id} className={`rounded px-2 py-0.5 ${tagId === t.id ? "font-semibold" : "hover:bg-surface-2"}`} style={tagId === t.id ? { background: `${t.color}22`, color: t.color } : { color: t.color }}>
                    {t.name}
                  </Link>
                ))}
              </div>
            ) : null}
          </div>
          <ul className="flex-1 overflow-y-auto">
            {convs.map((cv) => {
              const active = cv.id === selectedId;
              const activeCls = active
                ? hasSelection
                  ? "border-brand bg-brand-50"
                  : "border-transparent lg:border-brand lg:bg-brand-50"
                : "border-transparent hover:bg-surface-2 active:bg-surface-2";
              const cvTags = rowTags.get(cv.id) ?? [];
              return (
                <li key={cv.id}>
                  <Link href={convHref(cv.id)} data-conv={cv.id} className={`flex items-center gap-3 border-l-2 px-4 py-3.5 transition-colors lg:py-3 ${activeCls}`}>
                    <span className="avatar">{initials(cv.contactName)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-ink">{cv.contactName}</span>
                        {cv.platform !== "whatsapp" ? <span data-platform={cv.platform} className="badge badge-muted text-[9px]">{platformLabel(cv.platform)}</span> : null}
                        {cv.unread ? <span className="h-2 w-2 shrink-0 rounded-full bg-wa" /> : null}
                        {cv.status === "resolved" ? <span data-conv-status="resolved" className="badge badge-muted text-[9px]">Resolvida</span> : null}
                      </div>
                      <div className="truncate text-xs text-faint">{convSubtitle(cv)}</div>
                      <div className="truncate text-[11px] text-faint" data-assignee={cv.assigneeId ?? ""}>
                        {cv.assigneeId ? `Resp.: ${nameMap.get(cv.assigneeId) ?? "—"}` : "Sem responsável"}
                      </div>
                      {cvTags.length > 0 ? (
                        <div className="mt-0.5 flex flex-wrap gap-1">
                          {cvTags.map((t) => (
                            <span key={t.id} className="rounded px-1.5 py-0.5 text-[9px] font-medium" style={{ background: `${t.color}22`, color: t.color }}>{t.name}</span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                    <span className="shrink-0 text-[11px] text-faint">{timeAgo(cv.lastMessageAt)}</span>
                  </Link>
                </li>
              );
            })}
            {convs.length === 0 ? <li className="p-6 text-center text-sm text-muted">Nenhuma conversa.</li> : null}
          </ul>
        </div>

        {/* Thread */}
        <div className={`${hasSelection ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col lg:flex`}>
          {selected ? (
            <>
              <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5 lg:px-5 lg:py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Link href="/mensagens" aria-label="Voltar para conversas" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-surface-2 lg:hidden">
                    <IconChevron className="h-5 w-5 rotate-180" />
                  </Link>
                  <span className="avatar shrink-0">{initials(selected.contactName)}</span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-ink">{selected.contactName}</span>
                      {selected.platform !== "whatsapp" ? <span data-thread-platform={selected.platform} className="badge badge-muted text-[9px]">{platformLabel(selected.platform)}</span> : null}
                      {selected.status === "resolved" ? <span data-thread-status="resolved" className="badge badge-muted text-[9px]">Resolvida</span> : null}
                    </div>
                    <div className="truncate text-xs text-faint">{convSubtitle(selected)}</div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <form action={assignConversation} className="flex items-center gap-1" data-assign-form>
                    <input type="hidden" name="conversationId" value={selected.id} />
                    <select name="assigneeId" defaultValue={selected.assigneeId ?? ""} className="select select-xs max-w-[8.5rem]" aria-label="Responsável" data-assignee-select>
                      <option value="">Sem responsável</option>
                      {eligible.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                    </select>
                    <button type="submit" className="btn btn-xs btn-outline">Atribuir</button>
                  </form>
                  {teamList.length > 0 ? (
                    <form action={assignConversationTeam} className="flex items-center gap-1" data-team-form>
                      <input type="hidden" name="conversationId" value={selected.id} />
                      <select name="teamId" defaultValue={selected.assignedTeamId ?? ""} className="select select-xs max-w-[8.5rem]" aria-label="Setor" data-team-select>
                        <option value="">Sem setor</option>
                        {teamList.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                      <button type="submit" className="btn btn-xs btn-outline">Setor</button>
                    </form>
                  ) : null}
                  {connectedChannels.length > 1 && !isExternalChannel ? (
                    <form action={routeConversationToChannel} className="flex items-center gap-1" data-route-form>
                      <input type="hidden" name="conversationId" value={selected.id} />
                      <select name="channelId" defaultValue={selected.channelId ?? ""} className="select select-xs max-w-[8.5rem]" aria-label="Número" data-channel-select>
                        {connectedChannels.map((ch) => <option key={ch.id} value={ch.id}>{ch.label}</option>)}
                      </select>
                      <button type="submit" className="btn btn-xs btn-outline">Mover</button>
                    </form>
                  ) : null}
                  <form action={setConversationStatus} data-status-form>
                    <input type="hidden" name="conversationId" value={selected.id} />
                    <input type="hidden" name="status" value={selected.status === "resolved" ? "open" : "resolved"} />
                    <button type="submit" className="btn btn-xs btn-outline" data-status-toggle>
                      {selected.status === "resolved" ? "Reabrir" : "Resolver"}
                    </button>
                  </form>
                  {/* §6.3 — assumir o atendimento (pausa a IA) ou devolver para a IA */}
                  {!aiActiveOnChannel && !selected.aiPaused ? null : selected.aiPaused ? (
                    <form action={handBackToAgent} data-handback-form>
                      <input type="hidden" name="conversationId" value={selected.id} />
                      <span className="badge badge-muted mr-1" data-ai-state="paused">Atendimento humano</span>
                      <button type="submit" className="btn btn-xs btn-outline" data-handback>Devolver para a IA</button>
                    </form>
                  ) : (
                    <form action={takeOverConversation} data-takeover-form>
                      <input type="hidden" name="conversationId" value={selected.id} />
                      <span className="badge badge-success mr-1" data-ai-state="ai">IA ativa</span>
                      <button type="submit" className="btn btn-xs btn-outline" data-takeover>Assumir atendimento</button>
                    </form>
                  )}
                  {selected.patientId ? (
                    <Link href={`/pacientes/${selected.patientId}`} className="btn btn-sm btn-outline">
                      <IconUsers className="h-4 w-4" /> <span className="hidden sm:inline">Ver ficha</span>
                    </Link>
                  ) : null}
                </div>
              </div>

              {/* Etiquetas + notas internas (§2.4/§2.6) */}
              <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-3 py-2 text-xs lg:px-5">
                <div className="flex flex-wrap items-center gap-1" data-thread-tags>
                  {selectedTags.map((t) => (
                    <span key={t.id} className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium" style={{ background: `${t.color}22`, color: t.color }}>
                      {t.name}
                      <form action={untagConversation} className="inline">
                        <input type="hidden" name="conversationId" value={selected.id} />
                        <input type="hidden" name="tagId" value={t.id} />
                        <button type="submit" aria-label={`Remover ${t.name}`} className="opacity-70 hover:opacity-100">×</button>
                      </form>
                    </span>
                  ))}
                  {availableTags.length > 0 ? (
                    <details className="relative inline-block">
                      <summary className="cursor-pointer list-none rounded border border-line-strong px-1.5 py-0.5 text-[10px] text-muted hover:bg-surface" data-add-tag>+ etiqueta</summary>
                      <div className="absolute left-0 top-full z-20 mt-1 w-44 rounded-lg border border-line bg-surface p-1 shadow-[var(--shadow-lift)]">
                        {availableTags.map((t) => (
                          <form key={t.id} action={tagConversation}>
                            <input type="hidden" name="conversationId" value={selected.id} />
                            <input type="hidden" name="tagId" value={t.id} />
                            <button type="submit" data-apply-tag={t.id} className="block w-full rounded px-2 py-1 text-left text-[11px] hover:bg-surface-2" style={{ color: t.color }}>{t.name}</button>
                          </form>
                        ))}
                      </div>
                    </details>
                  ) : null}
                </div>
                <details className="ml-auto">
                  <summary className="cursor-pointer list-none rounded border border-line-strong px-2 py-0.5 text-[11px] font-medium text-muted hover:bg-surface" data-notes-toggle>
                    Notas internas{notes.length ? ` (${notes.length})` : ""}
                  </summary>
                  <div className="mt-2 w-full space-y-2" data-notes-panel>
                    <p className="text-[10px] text-faint">Só a equipe vê estas notas. Nunca são enviadas ao paciente.</p>
                    {notes.map((n) => (
                      <div key={n.id} className="rounded-lg bg-surface p-2" data-note>
                        <div className="text-[10px] text-faint">{n.authorName} · {n.createdAt.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</div>
                        <div className="whitespace-pre-wrap text-xs text-ink">{n.body}</div>
                      </div>
                    ))}
                    <form action={addConversationNote} className="flex gap-2">
                      <input type="hidden" name="conversationId" value={selected.id} />
                      <input name="noteBody" required placeholder="Escreva uma nota interna" className="min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-2 py-1 text-xs outline-none focus:border-brand" data-note-input />
                      <button type="submit" className="btn btn-xs btn-outline">Salvar nota</button>
                    </form>
                  </div>
                </details>
              </div>

              <ConversationView
                key={selected.id}
                conversationId={selected.id}
                initialMessages={msgs}
                initialHasMore={hasMore}
                blocked={blocked}
                quickReplies={quickReplies}
                windowOpen={isWindowOpen}
                templates={templates}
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
