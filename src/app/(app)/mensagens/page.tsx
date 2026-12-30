import Link from "next/link";
import { and, asc, desc, eq, gte, inArray } from "drizzle-orm";
import { db } from "@/db";
import { waConversations, patients, companies, appointments, aiChannelAssignments, services, payments, automationJobs } from "@/db/schema";
import { requireUser, requireCap, tenantFilter } from "@/lib/guard";
import { saoPauloWallNow } from "@/lib/tz";
import { hasCap } from "@/lib/rbac";
import { loadLatest } from "@/lib/chat";
import { listReplies } from "@/lib/quick-replies-server";
import { renderReply } from "@/lib/quick-replies";
import { listApprovedTemplates } from "@/lib/whatsapp/templates";
import { windowOpen } from "@/lib/whatsapp/window";
import { listInboxConversations, tagsForConversations, listCompanyTags, conversationNotes, type InboxQuery } from "@/lib/conversations-server";
import { tagConversation, untagConversation, assignConversationTeam, routeConversationToChannel } from "@/lib/actions/conversations";
import { listChannels } from "@/lib/whatsapp/channels";
import { teams } from "@/db/schema";
import { timeAgo } from "@/lib/format";
import { eligibleAssignees, assigneeNames } from "@/lib/assignment-server";
import { assignConversation } from "@/lib/actions/assignment";
import ConversationView from "@/components/mensagens/ConversationView";
import ThreadActions from "@/components/mensagens/ThreadActions";
import ChargeBar from "@/components/mensagens/ChargeBar";
import NoteComposer from "@/components/mensagens/NoteComposer";
import { BulkProvider, BulkBar, RowCheckbox, BulkListSpacer } from "@/components/mensagens/InboxBulk";
import InboxLive from "@/components/mensagens/InboxLive";
import { SubmitButton } from "@/components/ui/SubmitButton";
import PageHeader from "@/components/PageHeader";
import { IconMessage, IconUsers, IconChevron, IconPlus } from "@/components/icons";

type InboxFilter = InboxQuery["filter"];
// Teto do painel de conversas: carrega as mais recentes e usa busca/filtros
// para alcançar as antigas, em vez de rolar uma lista sem fim.
const INBOX_LIMIT = 150;
const FILTERS: { key: InboxFilter; label: string }[] = [
  { key: "all", label: "Todas" },
  { key: "unread", label: "Não lidas" },
  { key: "unassigned", label: "Sem responsável" },
  { key: "mine", label: "Minhas" },
  { key: "resolved", label: "Resolvidas" },
  { key: "snoozed", label: "Adiadas" },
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

export const metadata = { title: "Mensagens" };

export default async function MensagensPage({ searchParams }: { searchParams: Promise<{ c?: string; filter?: string; q?: string; tag?: string; saved?: string; err?: string; conflict?: string; want?: string }> }) {
  const { c, filter: filterRaw, q: qRaw, tag: tagRaw, saved, err, conflict, want } = await searchParams;
  const user = await requireUser();
  await requireCap(user, "inbox.view");

  const filter: InboxFilter = (["unassigned", "mine", "unread", "resolved", "snoozed"] as string[]).includes(filterRaw ?? "") ? (filterRaw as InboxFilter) : "all";
  const q = (qRaw ?? "").trim();
  const tagId = tagRaw || undefined;

  const [convs, allTags, teamList, allChannels] = await Promise.all([
    listInboxConversations(user, { filter, q, tagId, limit: INBOX_LIMIT }),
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

  // Mensagens agendadas ainda pendentes nesta conversa (§2b): o operador vê as
  // que vão disparar e pode cancelá-las antes.
  let scheduled: { id: string; runAt: string; body: string }[] = [];
  if (selected) {
    const rows = await db
      .select({ id: automationJobs.id, runAt: automationJobs.runAt, payload: automationJobs.payload })
      .from(automationJobs)
      .where(and(eq(automationJobs.companyId, user.companyId), eq(automationJobs.kind, "message.scheduled"), eq(automationJobs.refId, selected.id), eq(automationJobs.status, "pending")))
      .orderBy(asc(automationJobs.runAt));
    scheduled = rows.map((r) => ({ id: r.id, runAt: r.runAt.toISOString(), body: String((r.payload as { body?: string }).body ?? "") }));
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
        .where(and(eq(appointments.patientId, selected.patientId), gte(appointments.startsAt, saoPauloWallNow()), tenantFilter(user, appointments.companyId, appointments.clinicId)))
        .orderBy(asc(appointments.startsAt))
        .limit(1);
      if (appt) proximaConsulta = appt.startsAt.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
    }
    const ctx = { nome: selected.contactName, clinica: coRows[0]?.name, proximaConsulta };
    quickReplies = raws.map((r) => ({ id: r.id, shortcut: r.shortcut, title: r.title, text: renderReply(r.body, ctx) }));
  }

  // Fase 8 §4 — "função de escolha" da equipe: enviar cobrança e confirmar
  // pagamento de dentro da conversa. Só para quem tem financeiro (finance.view).
  const canFinance = hasCap(user.capabilities, "finance.view");
  const canAgenda = hasCap(user.capabilities, "agenda.view");
  let chargeServices: { id: string; name: string }[] = [];
  let openCharge: { id: string; amountCents: number } | null = null;
  if (canFinance && selected?.patientId) {
    chargeServices = await db
      .select({ id: services.id, name: services.name })
      .from(services)
      .where(and(eq(services.companyId, user.companyId), eq(services.active, true)))
      .orderBy(asc(services.name));
    const oc = await db
      .select({ id: payments.id, amountCents: payments.amountCents })
      .from(payments)
      .where(and(eq(payments.companyId, user.companyId), eq(payments.patientId, selected.patientId), inArray(payments.status, ["pending", "sent", "awaiting"])))
      .orderBy(desc(payments.createdAt))
      .limit(1);
    openCharge = oc[0] ?? null;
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

      {saved === "responsavel" && <div className="anim-field mb-3 rounded-lg border border-success/30 bg-success-50 p-2 text-sm text-success" data-saved>Responsável atualizado.</div>}
      {saved === "lead" && <div className="anim-field mb-3 rounded-lg border border-success/30 bg-success-50 p-2 text-sm text-success" data-saved>Novo contato registrado e distribuído.</div>}
      {saved === "existente" && <div className="anim-field mb-3 rounded-lg border border-warn/30 bg-warn-50 p-2 text-sm text-warn" data-saved>Já havia uma conversa com este número. Abrimos a existente em vez de criar outra.</div>}
      {err === "responsavel" && <div className="anim-field mb-3 rounded-lg border border-warn/30 bg-warn-50 p-2 text-sm text-warn">Responsável inválido.</div>}
      {saved === "agendada" && <div className="anim-field mb-3 rounded-lg border border-success/30 bg-success-50 p-2 text-sm text-success" data-saved>Mensagem agendada.</div>}
      {saved === "reagendada" && <div className="anim-field mb-3 rounded-lg border border-success/30 bg-success-50 p-2 text-sm text-success" data-saved>Agendamento atualizado.</div>}
      {err === "agendar" && <div className="anim-field mb-3 rounded-lg border border-warn/30 bg-warn-50 p-2 text-sm text-warn">Escolha uma data e hora futuras (até 60 dias) e escreva a mensagem.</div>}

      <div className="hidden lg:block">
        <PageHeader Icon={IconMessage} iconColor="#0284c7" title="Mensagens" subtitle="Inbox de WhatsApp da clínica.">
          <Link href="/configuracoes/respostas" className="btn btn-sm btn-outline">Respostas rápidas</Link>
        </PageHeader>
      </div>

      <div className="flex h-[calc(100dvh-6.25rem)] min-h-[28rem] flex-col overflow-hidden rounded-2xl border border-line bg-surface shadow-[var(--shadow-card)] lg:h-[calc(100dvh-9rem)] lg:flex-row">
        {/* Conversas */}
        <div className={`relative ${hasSelection ? "hidden" : "flex"} min-w-0 flex-1 flex-col lg:flex lg:w-[21rem] lg:flex-none lg:border-r lg:border-line`}>
          <BulkProvider>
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
            <div className="mt-2 flex flex-wrap gap-1.5 text-xs" data-inbox-filters>
              {FILTERS.map((f) => (
                <Link key={f.key} href={hrefWith({ filter: f.key })} data-filter={f.key} aria-current={filter === f.key || undefined} className="chip">
                  {f.label}
                </Link>
              ))}
            </div>
            {/* Filtro por etiqueta (§2.4) */}
            {allTags.length > 0 ? (
              <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px]" data-tag-filters>
                <span className="text-[11px] font-semibold uppercase tracking-wide text-faint">Etiqueta:</span>
                <Link href={hrefWith({ tag: "" })} aria-current={!tagId || undefined} className="chip">todas</Link>
                {allTags.map((t) => (
                  <Link
                    key={t.id}
                    href={hrefWith({ tag: t.id })}
                    data-tag-filter={t.id}
                    aria-current={tagId === t.id || undefined}
                    className="inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-medium shadow-[0_1px_1px_rgba(16,29,54,0.04)] transition-all duration-150 ease-out hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas"
                    style={
                      tagId === t.id
                        ? { backgroundColor: t.color, color: "#fff", borderColor: t.color }
                        : { backgroundColor: `${t.color}14`, color: t.color, borderColor: `${t.color}55` }
                    }
                  >
                    <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: tagId === t.id ? "#fff" : t.color }} />
                    {t.name}
                  </Link>
                ))}
              </div>
            ) : null}
          </div>
          <BulkBar allIds={convs.map((x) => x.id)} assignees={eligible} tags={allTags} />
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
                <li key={cv.id} className="flex items-stretch">
                  <span className="flex items-center pl-3"><RowCheckbox id={cv.id} /></span>
                  <Link href={convHref(cv.id)} data-conv={cv.id} className={`flex min-w-0 flex-1 items-center gap-3 border-l-2 py-3.5 pl-2 pr-4 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand lg:py-3 ${activeCls}`}>
                    <span className="avatar">{initials(cv.contactName)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-ink" title={cv.contactName}>{cv.contactName}</span>
                        {cv.platform !== "whatsapp" ? <span data-platform={cv.platform} className="badge badge-muted text-[9px]">{platformLabel(cv.platform)}</span> : null}
                        {cv.unread ? <span className="h-2 w-2 shrink-0 rounded-full bg-wa" /> : null}
                        {cv.status === "resolved" ? <span data-conv-status="resolved" className="badge badge-muted text-[9px]">Resolvida</span> : null}
                      </div>
                      <div className="truncate text-xs text-faint" title={convSubtitle(cv)}>{convSubtitle(cv)}</div>
                      <div className="truncate text-[11px] text-faint" data-assignee={cv.assigneeId ?? ""} title={cv.assigneeId ? `Resp.: ${nameMap.get(cv.assigneeId) ?? "—"}` : "Sem responsável"}>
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
            {convs.length === 0 ? (
              <li className="px-6 py-10 text-center">
                {q || tagId || filter !== "all" ? (
                  <>
                    <p className="text-sm text-muted">Nenhuma conversa encontrada com esses filtros.</p>
                    <Link href="/mensagens" className="mt-2 inline-block text-xs link font-medium" data-clear-inbox-filters>Limpar filtros e busca</Link>
                  </>
                ) : (
                  <p className="text-sm text-muted">Nenhuma conversa ainda. As mensagens recebidas aparecem aqui.</p>
                )}
              </li>
            ) : null}
            {convs.length >= INBOX_LIMIT ? (
              <li className="px-4 py-3 text-center text-[11px] text-faint" data-inbox-capped>
                Mostrando as {INBOX_LIMIT} conversas mais recentes. Use a busca para encontrar outras.
              </li>
            ) : null}
            <BulkListSpacer />
          </ul>
          </BulkProvider>
        </div>

        {/* Thread */}
        <div className={`${hasSelection ? "flex" : "hidden"} min-h-0 min-w-0 flex-1 flex-col lg:flex`}>
          {selected ? (
            <>
              {conflict ? (
                <div className="anim-field flex flex-wrap items-center gap-2 border-b border-warn/30 bg-warn-50 px-3 py-2 text-sm text-warn lg:px-5" data-assign-conflict>
                  <span>
                    Esta conversa foi assumida por <span className="font-semibold">{conflict}</span> enquanto você a via. Reatribuir assim mesmo?
                  </span>
                  <form action={assignConversation} className="ml-auto flex items-center gap-2">
                    <input type="hidden" name="conversationId" value={selected.id} />
                    <input type="hidden" name="assigneeId" value={want ?? ""} />
                    <input type="hidden" name="force" value="1" />
                    <SubmitButton className="btn btn-xs btn-danger" pendingLabel="Reatribuindo..." data-assign-conflict-confirm>Reatribuir assim mesmo</SubmitButton>
                  </form>
                  <Link href={`/mensagens?c=${selected.id}`} className="rounded px-2 py-0.5 text-xs font-medium text-warn transition-colors hover:bg-warn-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-warn">Manter como está</Link>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2.5 lg:px-5 lg:py-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Link href="/mensagens" aria-label="Voltar para conversas" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand lg:hidden">
                    <IconChevron className="h-5 w-5 rotate-180" />
                  </Link>
                  <span className="avatar shrink-0">{initials(selected.contactName)}</span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-semibold text-ink" title={selected.contactName}>{selected.contactName}</span>
                      {selected.platform !== "whatsapp" ? <span data-thread-platform={selected.platform} className="badge badge-muted text-[9px]">{platformLabel(selected.platform)}</span> : null}
                      {selected.status === "resolved" ? <span data-thread-status="resolved" className="badge badge-muted text-[9px]">Resolvida</span> : null}
                    </div>
                    <div className="truncate text-xs text-faint" title={convSubtitle(selected)}>{convSubtitle(selected)}</div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <form action={assignConversation} className="flex items-center gap-1" data-assign-form>
                    <input type="hidden" name="conversationId" value={selected.id} />
                    <input type="hidden" name="knownAssigneeId" value={selected.assigneeId ?? ""} />
                    <select name="assigneeId" defaultValue={selected.assigneeId ?? ""} className="select select-xs max-w-[8.5rem]" aria-label="Responsável" data-assignee-select>
                      <option value="">Sem responsável</option>
                      {eligible.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                    </select>
                    <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Atribuindo...">Atribuir</SubmitButton>
                  </form>
                  {teamList.length > 0 ? (
                    <form action={assignConversationTeam} className="flex items-center gap-1" data-team-form>
                      <input type="hidden" name="conversationId" value={selected.id} />
                      <select name="teamId" defaultValue={selected.assignedTeamId ?? ""} className="select select-xs max-w-[8.5rem]" aria-label="Setor" data-team-select>
                        <option value="">Sem setor</option>
                        {teamList.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </select>
                      <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Salvando...">Setor</SubmitButton>
                    </form>
                  ) : null}
                  {connectedChannels.length > 1 && !isExternalChannel ? (
                    <form action={routeConversationToChannel} className="flex items-center gap-1" data-route-form>
                      <input type="hidden" name="conversationId" value={selected.id} />
                      <select name="channelId" defaultValue={selected.channelId ?? ""} className="select select-xs max-w-[8.5rem]" aria-label="Número" data-channel-select>
                        {connectedChannels.map((ch) => <option key={ch.id} value={ch.id}>{ch.label}</option>)}
                      </select>
                      <SubmitButton className="btn btn-xs btn-outline" pendingLabel="Movendo...">Mover</SubmitButton>
                    </form>
                  ) : null}
                  {/* §6.3 — situação da conversa + assumir/devolver o atendimento da IA */}
                  <ThreadActions
                    conversationId={selected.id}
                    status={selected.status === "resolved" ? "resolved" : "open"}
                    showAiControl={aiActiveOnChannel}
                    aiPaused={!!selected.aiPaused}
                    snoozedUntil={selected.snoozedUntil ? new Date(selected.snoozedUntil).toISOString() : null}
                  />
                  {selected.patientId ? (
                    <Link href={`/pacientes/${selected.patientId}`} className="btn btn-sm btn-outline">
                      <IconUsers className="h-4 w-4" /> <span className="hidden sm:inline">Ver ficha</span>
                    </Link>
                  ) : null}
                  {/* §14.5 — reservar/agendar sem perder a conversa: abre a agenda com o
                      paciente já preenchido (respeita a regra de pré-pagamento/retenção). */}
                  {canAgenda && selected.patientId ? (
                    <Link href={`/agenda?paciente=${selected.patientId}#novo`} className="btn btn-sm btn-outline" data-book-from-thread title="Agendar um horário para este paciente">
                      <IconPlus className="h-4 w-4" /> <span className="hidden sm:inline">Agendar</span>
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
                        <button type="submit" aria-label={`Remover ${t.name}`} className="rounded text-muted transition-colors hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger">×</button>
                      </form>
                    </span>
                  ))}
                  {availableTags.length > 0 ? (
                    <details className="relative inline-block">
                      <summary className="cursor-pointer list-none rounded border border-line-strong px-1.5 py-0.5 text-[10px] text-muted transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand" data-add-tag>+ etiqueta</summary>
                      <div className="anim-pop origin-top-left absolute left-0 top-full z-20 mt-1 w-44 rounded-lg border border-line bg-surface p-1 shadow-[var(--shadow-lift)]">
                        {availableTags.map((t) => (
                          <form key={t.id} action={tagConversation}>
                            <input type="hidden" name="conversationId" value={selected.id} />
                            <input type="hidden" name="tagId" value={t.id} />
                            <button type="submit" data-apply-tag={t.id} className="block w-full rounded px-2 py-1 text-left text-[11px] transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand" style={{ color: t.color }}>{t.name}</button>
                          </form>
                        ))}
                      </div>
                    </details>
                  ) : null}
                </div>
                <details className="ml-auto">
                  <summary className="cursor-pointer list-none rounded border border-line-strong px-2 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand" data-notes-toggle>
                    Notas internas{notes.length ? ` (${notes.length})` : ""}
                  </summary>
                  <div className="mt-2 w-full space-y-2" data-notes-panel>
                    <p className="text-[10px] text-faint">Só a equipe vê estas notas. Nunca são enviadas ao paciente.</p>
                    {notes.map((n) => (
                      <div key={n.id} className="rounded-lg bg-surface p-2" data-note>
                        <div className="text-[10px] text-faint">{n.authorName} · {n.createdAt.toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" })}</div>
                        <div className="whitespace-pre-wrap text-xs text-ink">{n.body}</div>
                      </div>
                    ))}
                    <NoteComposer conversationId={selected.id} colleagues={eligible} />
                  </div>
                </details>
              </div>

              {/* §4 — cobrança pela conversa: enviar link e confirmar pagamento,
                  sem sair do thread. Mesma regra de pré-pagamento e auditoria da IA. */}
              {canFinance && selected.patientId ? (
                <ChargeBar conversationId={selected.id} services={chargeServices} openCharge={openCharge} />
              ) : null}

              <ConversationView
                key={selected.id}
                conversationId={selected.id}
                initialMessages={msgs}
                initialHasMore={hasMore}
                blocked={blocked}
                quickReplies={quickReplies}
                windowOpen={isWindowOpen}
                templates={templates}
                scheduled={scheduled}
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
