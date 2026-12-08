"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useTransition } from "react";
import { markRead, sendMessage } from "@/lib/actions/messages";
import { suggestReply } from "@/lib/actions/ai";
import { IconSparkles } from "@/components/icons";

type Msg = {
  id: string;
  direction: "in" | "out";
  body: string;
  createdAt: Date;
};
type RawMsg = { id: string; direction: "in" | "out"; body: string; createdAt: string };

const POLL_MS = 3000; // how often the thread checks for new messages
const NEAR_BOTTOM_PX = 80; // within this of the bottom counts as "reading the newest"
const TOP_TRIGGER_PX = 48; // scrolling this close to the top loads older history

function normalize(m: RawMsg): Msg {
  return { ...m, createdAt: new Date(m.createdAt) };
}

/**
 * Full conversation island: a live, scrollable message list plus the composer.
 *
 * - Opens pinned to the newest message and follows new ones as they arrive.
 * - Polls for new messages so incoming/outgoing show up without a reload.
 * - Loads older history on demand when the user scrolls to the top (infinite scroll).
 * - Sending appends the bubble instantly (optimistic); the poll reconciles it with
 *   the stored row, de-duplicated by id so nothing shows twice.
 */
export default function ConversationView({
  conversationId,
  initialMessages,
  initialHasMore,
  blocked = null,
}: {
  conversationId: string;
  initialMessages: Msg[];
  initialHasMore: boolean;
  blocked?: string | null;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [aiPending, startAi] = useTransition();
  const [qualification, setQualification] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);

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
    const temp: Msg = { id: `optimistic-${Date.now()}`, direction: "out", body, createdAt: new Date() };
    stickToBottom.current = true;
    setMessages((prev) => [...prev, temp]);
    formRef.current?.reset();
    setQualification(null);
    setNotConfigured(false);
    await sendMessage(fd);
    // Pull the stored row straight away so the optimistic bubble reconciles fast.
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
              {m.body}
              <div className={`mt-0.5 text-right text-[10px] ${m.direction === "out" ? "text-white/70" : "text-faint"}`}>
                {m.createdAt.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
              </div>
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
