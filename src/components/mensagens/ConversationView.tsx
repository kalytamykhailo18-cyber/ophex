"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { markRead, sendMessage, retryMessage, sendTemplate, sendMedia } from "@/lib/actions/messages";
import { suggestReply } from "@/lib/actions/ai";
import { IconSparkles } from "@/components/icons";

type MsgKind = "text" | "image" | "audio" | "document";
type MsgStatus = "queued" | "sent" | "delivered" | "read" | "failed";
type Msg = {
  id: string;
  direction: "in" | "out";
  kind: MsgKind;
  body: string;
  mediaType: string | null;
  fileName: string | null;
  status: MsgStatus;
  statusDetail: string | null;
  createdAt: Date;
};
type RawMsg = {
  id: string;
  direction: "in" | "out";
  kind?: MsgKind;
  body: string;
  mediaType?: string | null;
  fileName?: string | null;
  status?: MsgStatus;
  statusDetail?: string | null;
  createdAt: string;
};

// Ícone de entrega da mensagem de saída (estilo WhatsApp): relógio -> ✓ -> ✓✓
// cinza -> ✓✓ azul -> ⚠ falhou.
function StatusTick({ status }: { status: MsgStatus }) {
  if (status === "failed") return <span title="Falha no envio">⚠</span>;
  if (status === "queued") return <span title="Enviando">🕓</span>;
  if (status === "read") return <span title="Lida" className="text-sky-300">✓✓</span>;
  if (status === "delivered") return <span title="Entregue">✓✓</span>;
  return <span title="Enviada">✓</span>;
}

const POLL_MS = 3000; // how often the thread checks for new messages
const NEAR_BOTTOM_PX = 80; // within this of the bottom counts as "reading the newest"
const TOP_TRIGGER_PX = 48; // scrolling this close to the top loads older history

function normalize(m: RawMsg): Msg {
  return {
    id: m.id,
    direction: m.direction,
    kind: m.kind ?? "text",
    body: m.body,
    mediaType: m.mediaType ?? null,
    fileName: m.fileName ?? null,
    status: m.status ?? "sent",
    statusDetail: m.statusDetail ?? null,
    createdAt: new Date(m.createdAt),
  };
}

const MEDIA_LABEL: Record<MsgKind, string> = { text: "", image: "Imagem", audio: "Áudio", document: "Documento" };

/**
 * Full conversation island: a live, scrollable message list plus the composer.
 *
 * - Opens pinned to the newest message and follows new ones as they arrive.
 * - Polls for new messages so incoming/outgoing show up without a reload.
 * - Loads older history on demand when the user scrolls to the top (infinite scroll).
 * - Sending appends the bubble instantly (optimistic); the poll reconciles it with
 *   the stored row, de-duplicated by id so nothing shows twice.
 */
type QuickReply = { id: string; shortcut: string; title: string | null; text: string };
type Template = { id: string; name: string; bodyText: string };

export default function ConversationView({
  conversationId,
  initialMessages,
  initialHasMore,
  blocked = null,
  quickReplies = [],
  windowOpen = true,
  templates = [],
}: {
  conversationId: string;
  initialMessages: Msg[];
  initialHasMore: boolean;
  blocked?: string | null;
  quickReplies?: QuickReply[];
  windowOpen?: boolean;
  templates?: Template[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [aiPending, startAi] = useTransition();
  const [qualification, setQualification] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);

  // §14.9: seletor de respostas rápidas (variáveis já preenchidas para este contato).
  const [showQR, setShowQR] = useState(false);
  const [qrSearch, setQrSearch] = useState("");
  const qrFiltered = quickReplies.filter((r) => {
    const q = qrSearch.trim().toLowerCase();
    return !q || `${r.shortcut} ${r.title ?? ""} ${r.text}`.toLowerCase().includes(q);
  });
  const insertReply = (text: string) => {
    if (inputRef.current) {
      inputRef.current.value = text;
      inputRef.current.focus();
    }
    setShowQR(false);
    setQrSearch("");
  };

  const [messages, setMessages] = useState<Msg[]>(initialMessages);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loadingOlder, setLoadingOlder] = useState(false);

  // Refs the scroll/poll handlers read without re-subscribing.
  const knownIds = useRef<Set<string>>(new Set(initialMessages.map((m) => m.id)));
  const stickToBottom = useRef(true); // is the user parked at the newest message?
  const pendingPrepend = useRef<{ prevHeight: number; prevTop: number } | null>(null);
  const loadingOlderRef = useRef(false);
  const hasMoreRef = useRef(initialHasMore);
  const messagesRef = useRef<Msg[]>(initialMessages);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  useEffect(() => {
    hasMoreRef.current = hasMore;
  }, [hasMore]);

  // The newest real (server-persisted) message time drives the "after" poll cursor.
  const latestRealTime = useCallback(() => {
    let t = 0;
    for (const m of messagesRef.current) {
      if (!m.id.startsWith("optimistic-")) t = Math.max(t, m.createdAt.getTime());
    }
    return t ? new Date(t) : new Date(0);
  }, []);
  const oldestTime = useCallback(() => {
    const first = messagesRef.current.find((m) => !m.id.startsWith("optimistic-"));
    return first ? first.createdAt : new Date();
  }, []);

  // Position the scroll after each change: keep the view steady when prepending
  // older history, and glue to the bottom when the user is reading the newest.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (pendingPrepend.current) {
      const { prevHeight, prevTop } = pendingPrepend.current;
      el.scrollTop = el.scrollHeight - prevHeight + prevTop;
      pendingPrepend.current = null;
      return;
    }
    if (stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  // Open at the newest message and mark the conversation read.
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    stickToBottom.current = true;
    const fd = new FormData();
    fd.set("conversationId", conversationId);
    void markRead(fd);
  }, [conversationId]);

  // Merge server messages in, de-duplicated by id, dropping any optimistic twin.
  const mergeIncoming = useCallback((incoming: Msg[]) => {
    if (incoming.length === 0) return;
    setMessages((prev) => {
      const fresh = incoming.filter((m) => !knownIds.current.has(m.id));
      if (fresh.length === 0) return prev;
      for (const m of fresh) knownIds.current.add(m.id);
      let next = [...prev];
      // Reconcile optimistic sends: a real "out" message replaces its temp twin.
      for (const m of fresh) {
        if (m.direction === "out") {
          const tempIdx = next.findIndex((x) => x.id.startsWith("optimistic-") && x.body === m.body);
          if (tempIdx !== -1) next.splice(tempIdx, 1);
        }
      }
      next = [...next, ...fresh].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return next;
    });
  }, []);

  const poll = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/mensagens/messages?conversationId=${encodeURIComponent(conversationId)}&after=${encodeURIComponent(
          latestRealTime().toISOString(),
        )}`,
        { cache: "no-store" },
      );
      if (!res.ok) return;
      const data: { messages: RawMsg[] } = await res.json();
      mergeIncoming((data.messages ?? []).map(normalize));
    } catch {
      /* transient network error: the next tick retries */
    }
  }, [conversationId, latestRealTime, mergeIncoming]);

  // Poll while the tab is visible; poll once immediately when it becomes visible.
  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer) return;
      timer = setInterval(poll, POLL_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        void poll();
        start();
      } else {
        stop();
      }
    };
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [poll]);

  const loadOlder = useCallback(async () => {
    if (loadingOlderRef.current || !hasMoreRef.current) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const res = await fetch(
        `/api/mensagens/messages?conversationId=${encodeURIComponent(conversationId)}&before=${encodeURIComponent(
          oldestTime().toISOString(),
        )}`,
        { cache: "no-store" },
      );
      if (res.ok) {
        const data: { messages: RawMsg[]; hasMore: boolean } = await res.json();
        const older = (data.messages ?? []).map(normalize).filter((m) => !knownIds.current.has(m.id));
        if (older.length) {
          const el = scrollRef.current;
          pendingPrepend.current = { prevHeight: el?.scrollHeight ?? 0, prevTop: el?.scrollTop ?? 0 };
          for (const m of older) knownIds.current.add(m.id);
          setMessages((prev) => [...older, ...prev]);
        }
        setHasMore(Boolean(data.hasMore));
      }
    } catch {
      /* ignore: user can scroll again to retry */
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [conversationId, oldestTime]);

  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.clientHeight - el.scrollTop < NEAR_BOTTOM_PX;
    if (el.scrollTop < TOP_TRIGGER_PX) void loadOlder();
  }, [loadOlder]);

  function askAi() {
    setNotConfigured(false);
    setQualification(null);
    startAi(async () => {
      const res = await suggestReply(conversationId);
      if (!res.configured) {
        setNotConfigured(true);
        return;
      }
      if (res.reply && inputRef.current) inputRef.current.value = res.reply;
      if (res.qualification) setQualification(res.qualification);
    });
  }

  async function handleSend(fd: FormData) {
    const body = String(fd.get("body") ?? "").trim();
    if (!body) return;
    const temp: Msg = { id: `optimistic-${Date.now()}`, direction: "out", kind: "text", body, mediaType: null, fileName: null, status: "queued", statusDetail: null, createdAt: new Date() };
    stickToBottom.current = true;
    setMessages((prev) => [...prev, temp]);
    formRef.current?.reset();
    setQualification(null);
    setNotConfigured(false);
    await sendMessage(fd);
    // Pull the stored row straight away so the optimistic bubble reconciles fast.
    void poll();
  }

  // Reenvia uma mensagem que falhou. Atualiza a bolha de forma otimista; o
  // provedor (sandbox) confirma o envio.
  const retry = useCallback((messageId: string) => {
    setMessages((prev) => prev.map((x) => (x.id === messageId ? { ...x, status: "queued" as MsgStatus, statusDetail: null } : x)));
    const fd = new FormData();
    fd.set("messageId", messageId);
    void retryMessage(fd).then(() => {
      setMessages((prev) => prev.map((x) => (x.id === messageId ? { ...x, status: "sent" as MsgStatus, statusDetail: null } : x)));
    });
  }, []);

  // Anexo de mídia/documento (§1.7). Painel simples: nome do arquivo + legenda.
  const [showAttach, setShowAttach] = useState(false);
  const attachKind = (name: string): MsgKind => {
    const ext = name.trim().toLowerCase().split(".").pop() ?? "";
    if (["jpg", "jpeg", "png", "webp", "gif"].includes(ext)) return "image";
    if (["ogg", "mp3", "m4a", "wav", "aac", "opus"].includes(ext)) return "audio";
    return "document";
  };
  async function handleAttach(fd: FormData) {
    const fileName = String(fd.get("fileName") ?? "").trim();
    if (!fileName) return;
    const caption = String(fd.get("caption") ?? "").trim();
    const temp: Msg = { id: `optimistic-${Date.now()}`, direction: "out", kind: attachKind(fileName), body: caption, mediaType: null, fileName, status: "queued", statusDetail: null, createdAt: new Date() };
    stickToBottom.current = true;
    setMessages((prev) => [...prev, temp]);
    setShowAttach(false);
    await sendMedia(fd);
    void poll();
  }

  // Envia um modelo aprovado (fora da janela de 24h). Mostra a bolha na hora.
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  async function handleTemplate(fd: FormData) {
    const id = String(fd.get("templateId") ?? "");
    const tpl = templates.find((t) => t.id === id);
    if (!tpl) return;
    const temp: Msg = { id: `optimistic-${Date.now()}`, direction: "out", kind: "text", body: tpl.bodyText, mediaType: null, fileName: null, status: "queued", statusDetail: null, createdAt: new Date() };
    stickToBottom.current = true;
    setMessages((prev) => [...prev, temp]);
    await sendTemplate(fd);
    void poll();
  }

  return (
    <>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="flex-1 space-y-2 overflow-y-auto p-5"
        style={{ background: "linear-gradient(180deg,#f4f6fb,#eef2f8)" }}
      >
        {hasMore ? (
          <div className="py-1 text-center text-[11px] text-faint">
            {loadingOlder ? "Carregando mensagens..." : "Role para cima para ver o histórico"}
          </div>
        ) : null}
        {messages.map((m) => (
          <div key={m.id} className={`flex ${m.direction === "out" ? "justify-end" : "justify-start"}`}>
            <div
              className={`max-w-[82%] rounded-2xl px-3.5 py-2 text-sm shadow-[var(--shadow-card)] lg:max-w-[75%] ${
                m.direction === "out"
                  ? "rounded-br-sm bg-wa text-white"
                  : "rounded-bl-sm border border-line bg-surface text-ink"
              }`}
            >
              {m.kind !== "text" ? (
                <div className={`mb-0.5 flex items-center gap-1 text-[11px] font-semibold ${m.direction === "out" ? "text-white/90" : "text-brand"}`}>
                  <span aria-hidden>{m.kind === "image" ? "🖼️" : m.kind === "audio" ? "🎧" : "📎"}</span>
                  <span>{m.fileName ?? MEDIA_LABEL[m.kind]}</span>
                </div>
              ) : null}
              {m.body ? <div className="whitespace-pre-wrap break-words">{m.body}</div> : null}
              <div className={`mt-0.5 flex items-center justify-end gap-1 text-[10px] ${m.direction === "out" ? "text-white/70" : "text-faint"}`}>
                <span>{m.createdAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>
                {m.direction === "out" ? <StatusTick status={m.status} /> : null}
              </div>
              {m.direction === "out" && m.status === "failed" && !m.id.startsWith("optimistic-") ? (
                <div className="mt-1 flex items-center justify-end gap-2 text-[10px] text-white/90">
                  <span title={m.statusDetail ?? undefined}>{m.statusDetail ?? "Falha no envio"}</span>
                  <button
                    type="button"
                    data-retry={m.id}
                    onClick={() => retry(m.id)}
                    className="rounded-full bg-white/20 px-2 py-0.5 font-semibold hover:bg-white/30"
                  >
                    Reenviar
                  </button>
                </div>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-line bg-surface">
        {blocked ? (
          <div className="flex items-start gap-2 bg-danger-50 px-4 py-3 text-sm text-danger">
            <span className="mt-0.5 shrink-0 font-semibold">Bloqueado:</span>
            <span>{blocked}</span>
          </div>
        ) : !windowOpen ? (
          <div data-window-closed className="space-y-2 bg-warn-50 px-4 py-3 text-sm text-warn">
            <p>
              <span className="font-semibold">Fora da janela de 24h.</span> Passaram-se mais de 24h desde a última mensagem do contato. Só um modelo aprovado pode reabrir a conversa; a resposta do contato libera o texto livre.
            </p>
            {templates.length === 0 ? (
              <p className="text-xs">
                Nenhum modelo aprovado.{" "}
                <a href="/configuracoes/whatsapp/modelos" className="font-semibold underline">Criar um modelo</a>.
              </p>
            ) : (
              <form action={handleTemplate} className="flex flex-wrap items-center gap-2">
                <input type="hidden" name="conversationId" value={conversationId} />
                <select
                  name="templateId"
                  data-template-select
                  value={templateId}
                  onChange={(e) => setTemplateId(e.target.value)}
                  className="min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-brand"
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
                <button type="submit" className="btn btn-sm btn-wa shrink-0 rounded-full px-4">Enviar modelo</button>
              </form>
            )}
          </div>
        ) : (
          <>
        {qualification ? (
          <div className="flex items-start gap-2 bg-accent-50 px-4 py-2 text-xs text-accent">
            <IconSparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <span className="font-semibold">IA:</span> {qualification}
            </span>
          </div>
        ) : null}
        {notConfigured ? (
          <div className="bg-warn-50 px-4 py-2 text-xs text-warn">
            Conecte uma chave de IA para sugestões automáticas (ver aba Inteligência).
          </div>
        ) : null}
        <div className="relative">
          {showQR ? (
            <div data-testid="qr-panel" className="absolute bottom-full left-0 z-20 mb-2 max-h-72 w-[20rem] max-w-[90vw] overflow-y-auto rounded-xl border border-line bg-surface p-2 shadow-[var(--shadow-lift)]">
              <input
                autoFocus
                value={qrSearch}
                onChange={(e) => setQrSearch(e.target.value)}
                placeholder="Buscar resposta rápida"
                className="mb-2 w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand"
              />
              {qrFiltered.length === 0 ? (
                <p className="px-2 py-3 text-center text-xs text-faint">Nenhuma resposta rápida.</p>
              ) : (
                <ul className="space-y-1">
                  {qrFiltered.map((r) => (
                    <li key={r.id}>
                      <button type="button" data-qr={r.shortcut} onClick={() => insertReply(r.text)} className="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-surface-2">
                        <span className="text-xs font-semibold text-ink">/{r.shortcut}</span>
                        {r.title ? <span className="ml-1 text-[11px] text-faint">{r.title}</span> : null}
                        <span className="block truncate text-[11px] text-muted">{r.text}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : null}
          {showAttach ? (
            <div data-attach-panel className="absolute bottom-full left-0 z-20 mb-2 w-[22rem] max-w-[90vw] rounded-xl border border-line bg-surface p-3 shadow-[var(--shadow-lift)]">
              <p className="mb-2 text-xs font-semibold text-ink">Anexar arquivo</p>
              <form action={handleAttach} className="space-y-2">
                <input type="hidden" name="conversationId" value={conversationId} />
                <input name="fileName" required placeholder="Ex.: receita.pdf, exame.jpg, audio.ogg" className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand" />
                <input name="caption" placeholder="Legenda (opcional)" className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand" />
                <input name="sizeKb" type="number" min={0} defaultValue={256} className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand" />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowAttach(false)} className="btn btn-xs btn-ghost">Cancelar</button>
                  <button type="submit" className="btn btn-xs btn-wa">Enviar arquivo</button>
                </div>
                <p className="text-[10px] text-faint">Imagem, áudio ou documento (até 20 MB). O arquivo fica guardado na conta da clínica.</p>
              </form>
            </div>
          ) : null}
        </div>
        <form ref={formRef} action={handleSend} className="flex items-center gap-2 p-3">
          <input type="hidden" name="conversationId" value={conversationId} />
          <button
            type="button"
            onClick={askAi}
            disabled={aiPending}
            title="Sugerir resposta com IA"
            className="flex shrink-0 items-center gap-1 rounded-full border border-accent/40 px-3 py-2 text-xs font-semibold text-accent hover:bg-accent-50 disabled:opacity-60"
          >
            <IconSparkles className="h-3.5 w-3.5" /> {aiPending ? "..." : "IA"}
          </button>
          {quickReplies.length > 0 ? (
            <button
              type="button"
              data-testid="qr-toggle"
              onClick={() => setShowQR((v) => !v)}
              title="Respostas rápidas"
              className="flex shrink-0 items-center gap-1 rounded-full border border-line-strong px-3 py-2 text-xs font-semibold text-muted hover:bg-surface-2"
            >
              Respostas
            </button>
          ) : null}
          <button
            type="button"
            data-attach-toggle
            onClick={() => setShowAttach((v) => !v)}
            title="Anexar arquivo"
            className="flex shrink-0 items-center gap-1 rounded-full border border-line-strong px-3 py-2 text-xs font-semibold text-muted hover:bg-surface-2"
          >
            Anexar
          </button>
          <input
            ref={inputRef}
            name="body"
            required
            autoComplete="off"
            placeholder="Escreva uma mensagem"
            className="min-w-0 flex-1 rounded-full border border-line-strong bg-surface px-4 py-2.5 text-sm outline-none transition-all focus:border-brand focus:ring-4 focus:ring-brand-50"
          />
          <button type="submit" className="btn btn-sm btn-wa shrink-0 rounded-full px-4 sm:px-5">
            Enviar
          </button>
        </form>
          </>
        )}
      </div>
    </>
  );
}
