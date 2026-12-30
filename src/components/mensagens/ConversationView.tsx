"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useTransition } from "react";
import { markRead, sendMessage, retryMessage, sendTemplate, sendMedia, scheduleMessage, cancelScheduledMessage, editScheduledMessage } from "@/lib/actions/messages";
import { suggestReply } from "@/lib/actions/ai";
import { IconSparkles } from "@/components/icons";
import { Spinner, SubmitButton } from "@/components/ui/SubmitButton";

// Valor mínimo para o seletor de data/hora (agora + 1 min), no formato que o
// <input type="datetime-local"> espera (horário local do navegador).
const pad2 = (n: number) => String(n).padStart(2, "0");
// "YYYY-MM-DDTHH:MM" de um Date no horário local, para o <input datetime-local>.
function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function localMin(): string {
  return toLocalInput(new Date(Date.now() + 60 * 1000));
}

// Rascunho do compositor preservado por conversa (spec §557): o texto não enviado
// sobrevive à troca de conversa e a um recarregamento. Guardado no localStorage
// por id da conversa; limpo ao enviar.
const draftKey = (conversationId: string) => `ophex:inbox:draft:${conversationId}`;
function readDraft(conversationId: string): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(draftKey(conversationId)) ?? "";
  } catch {
    return "";
  }
}
function writeDraft(conversationId: string, value: string) {
  if (typeof window === "undefined") return;
  try {
    if (value.trim()) window.localStorage.setItem(draftKey(conversationId), value);
    else window.localStorage.removeItem(draftKey(conversationId));
  } catch {
    /* localStorage indisponível (modo privado/cota): o rascunho só não persiste */
  }
}

// Rascunho de ANEXO preservado por conversa (§557, continuação): o anexo ainda
// não enviado sobrevive à troca de conversa e ao recarregar, igual ao texto.
// Neste produto o anexo é descrito por campos de texto (nome do arquivo + legenda
// + tamanho; o binário é simulado), então cabe no localStorage.
type AttachDraft = { fileName: string; caption: string; sizeKb: string };
const ATTACH_EMPTY: AttachDraft = { fileName: "", caption: "", sizeKb: "256" };
const attachKey = (conversationId: string) => `ophex:inbox:attach:${conversationId}`;
function readAttachDraft(conversationId: string): AttachDraft {
  if (typeof window === "undefined") return { ...ATTACH_EMPTY };
  try {
    const raw = window.localStorage.getItem(attachKey(conversationId));
    if (!raw) return { ...ATTACH_EMPTY };
    const p = JSON.parse(raw) as Partial<AttachDraft>;
    return { fileName: p.fileName ?? "", caption: p.caption ?? "", sizeKb: p.sizeKb ?? "256" };
  } catch {
    return { ...ATTACH_EMPTY };
  }
}
function writeAttachDraft(conversationId: string, value: AttachDraft | null) {
  if (typeof window === "undefined") return;
  try {
    if (value && value.fileName.trim()) window.localStorage.setItem(attachKey(conversationId), JSON.stringify(value));
    else window.localStorage.removeItem(attachKey(conversationId));
  } catch {
    /* localStorage indisponível: o anexo só não persiste */
  }
}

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

// Motivo legível quando o reenvio é recusado (sem detalhe específico do provedor).
const RETRY_REASON: Record<string, string> = {
  window: "Janela de 24h fechada. Reabra a conversa com um modelo aprovado.",
  consent: "O contato retirou o consentimento para receber mensagens.",
  nochannel: "Nenhum número conectado para reenviar. Verifique o canal.",
  offline: "Canal desconectado. A mensagem não foi enviada.",
  provider: "O provedor recusou o envio. Tente novamente.",
  error: "Erro ao reenviar. Tente novamente.",
  gone: "Esta mensagem não está mais disponível para reenvio.",
  unsupported: "Tipo de arquivo não suportado.",
  toobig: "Arquivo acima do limite de 20 MB.",
  template: "Modelo indisponível ou não aprovado.",
};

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
  scheduled = [],
}: {
  conversationId: string;
  initialMessages: Msg[];
  initialHasMore: boolean;
  blocked?: string | null;
  quickReplies?: QuickReply[];
  windowOpen?: boolean;
  templates?: Template[];
  scheduled?: { id: string; runAt: string; body: string }[];
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [aiPending, startAi] = useTransition();
  const [sending, setSending] = useState(false);
  // Ids estáveis para ligar cada botão do compositor ao seu painel (aria-controls).
  const uid = useId();
  const qrPanelId = `${uid}-qr`;
  const attachPanelId = `${uid}-attach`;
  const schedPanelId = `${uid}-sched`;
  // Agendar envio (§2b): painel com data/hora; o texto vem do compositor.
  const [showSchedule, setShowSchedule] = useState(false);
  const [schedText, setSchedText] = useState("");
  // Editar uma mensagem agendada pendente (§2b): editor embutido na tira de
  // agendadas; muda texto/horário sem perder o lugar na fila.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState("");
  const [editAt, setEditAt] = useState("");
  const [qualification, setQualification] = useState<string | null>(null);
  const [notConfigured, setNotConfigured] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Persiste o rascunho do campo de texto (debounced) e restaura ao montar/trocar
  // de conversa. O compositor é não-controlado (usa inputRef), então guardamos o
  // valor cru no localStorage por conversa.
  const saveDraft = useCallback(() => {
    writeDraft(conversationId, inputRef.current?.value ?? "");
  }, [conversationId]);

  // Busca dentro da conversa (spec §556): filtra as mensagens já carregadas pelo
  // texto. Enquanto busca, a lista não gruda no rodapé (searchingRef).
  const [showSearch, setShowSearch] = useState(false);
  const [search, setSearch] = useState("");
  const searchingRef = useRef(false);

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
      writeDraft(conversationId, text);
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
    // Durante a busca a lista mostra um recorte filtrado: não reposiciona o scroll.
    if (searchingRef.current) return;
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
    // Restaura o rascunho desta conversa (§557): texto não enviado volta ao
    // trocar de conversa e após recarregar.
    if (inputRef.current) inputRef.current.value = readDraft(conversationId);
    // Restaura o rascunho de anexo desta conversa (§557): anexo não enviado volta.
    const ad = readAttachDraft(conversationId);
    setAttachFile(ad.fileName);
    setAttachCaption(ad.caption);
    setAttachSize(ad.sizeKb);
    setShowAttach(false);
    // Fecha o editor de agendamento ao trocar de conversa.
    setEditingId(null);
    // A busca é por conversa: fecha ao trocar.
    setShowSearch(false);
    setSearch("");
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
    setAiError(null);
    startAi(async () => {
      const res = await suggestReply(conversationId);
      if (!res.configured) {
        setNotConfigured(true);
        return;
      }
      // §2 "todo caso é mostrado": a ação do copiloto pode recusar com um motivo
      // (conversa fora do acesso, sem mensagens para basear a sugestão, falha da
      // IA). Antes esse ramo era descartado em silêncio — o atendente clicava e
      // nada acontecia. Agora o motivo aparece num aviso inline com "Tentar
      // novamente", sem sobrescrever o rascunho que ele já estava digitando.
      if (res.error) {
        setAiError(res.error);
        return;
      }
      if (res.reply && inputRef.current) {
        inputRef.current.value = res.reply;
        writeDraft(conversationId, res.reply);
      } else if (!res.reply) {
        setAiError("Não consegui gerar uma sugestão agora. Tente novamente.");
      }
      if (res.qualification) setQualification(res.qualification);
    });
  }

  async function handleSend(fd: FormData) {
    const body = String(fd.get("body") ?? "").trim();
    if (!body || sending) return;
    const tempId = `optimistic-${Date.now()}`;
    const temp: Msg = { id: tempId, direction: "out", kind: "text", body, mediaType: null, fileName: null, status: "queued", statusDetail: null, createdAt: new Date() };
    stickToBottom.current = true;
    setSending(true);
    setMessages((prev) => [...prev, temp]);
    formRef.current?.reset();
    // Mensagem a caminho (bolha otimista + reenvio em caso de falha): o rascunho
    // guardado já cumpriu seu papel, então é limpo aqui.
    writeDraft(conversationId, "");
    setQualification(null);
    setNotConfigured(false);
    setAiError(null);
    // O envio pode ser recusado depois que a tela carregou (consentimento retirado
    // por webhook, janela de 24h fechada, canal caiu). Ramifica no resultado para
    // não deixar a bolha presa em "enviando" (§52-56; nunca falhar em silêncio).
    try {
      const res = await sendMessage(fd);
      if (!res.ok) {
        setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, status: "failed" as MsgStatus, statusDetail: res.detail ?? RETRY_REASON[res.reason] ?? "Falha no envio." } : x)));
      }
    } catch {
      setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, status: "failed" as MsgStatus, statusDetail: "Erro ao enviar. Tente novamente." } : x)));
    } finally {
      setSending(false);
    }
    // Pull the stored row straight away so the optimistic bubble reconciles fast.
    // Quando o servidor gravou uma linha real (canal offline, provedor), o poll
    // substitui a bolha otimista pela linha persistida com o detalhe do servidor.
    void poll();
  }

  // Reenvia uma mensagem que falhou. Atualiza a bolha de forma otimista; o
  // provedor (sandbox) confirma o envio.
  const retry = useCallback((messageId: string) => {
    setMessages((prev) => prev.map((x) => (x.id === messageId ? { ...x, status: "queued" as MsgStatus, statusDetail: null } : x)));
    const fd = new FormData();
    fd.set("messageId", messageId);
    // Sem falso sucesso: o reenvio pode ser recusado (janela de 24h fechada, sem
    // número conectado, consentimento retirado, provedor). Ramifica no resultado —
    // "enviada" só quando de fato enviou; senão volta a "falha" com o motivo exato
    // no mesmo aviso inline (que já mostra o detalhe + "Reenviar").
    void retryMessage(fd)
      .then((res) => {
        setMessages((prev) =>
          prev.map((x) =>
            x.id === messageId
              ? res.ok
                ? { ...x, status: "sent" as MsgStatus, statusDetail: null }
                : { ...x, status: "failed" as MsgStatus, statusDetail: res.detail ?? RETRY_REASON[res.reason] ?? "Falha ao reenviar." }
              : x,
          ),
        );
      })
      .catch(() => {
        setMessages((prev) => prev.map((x) => (x.id === messageId ? { ...x, status: "failed" as MsgStatus, statusDetail: "Erro ao reenviar. Tente novamente." } : x)));
      });
  }, []);

  // Anexo de mídia/documento (§1.7). Campos controlados para preservar o anexo
  // não enviado por conversa (§557): nome do arquivo + legenda + tamanho.
  const [showAttach, setShowAttach] = useState(false);
  const [attachFile, setAttachFile] = useState("");
  const [attachCaption, setAttachCaption] = useState("");
  const [attachSize, setAttachSize] = useState("256");
  const persistAttach = useCallback(
    (next: AttachDraft) => writeAttachDraft(conversationId, next),
    [conversationId],
  );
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
    const tempId = `optimistic-${Date.now()}`;
    const temp: Msg = { id: tempId, direction: "out", kind: attachKind(fileName), body: caption, mediaType: null, fileName, status: "queued", statusDetail: null, createdAt: new Date() };
    stickToBottom.current = true;
    setMessages((prev) => [...prev, temp]);
    setShowAttach(false);
    // Mesmo contrato do texto (§52-56): ramifica no resultado para a bolha não
    // ficar presa em "enviando" quando o anexo é recusado (tipo/tamanho, janela,
    // consentimento retirado depois que a tela carregou).
    try {
      const res = await sendMedia(fd);
      if (!res.ok) {
        setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, status: "failed" as MsgStatus, statusDetail: res.detail ?? RETRY_REASON[res.reason] ?? "Falha no envio." } : x)));
      }
    } catch {
      setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, status: "failed" as MsgStatus, statusDetail: "Erro ao enviar. Tente novamente." } : x)));
    }
    // Anexo enviado: o rascunho de anexo já cumpriu seu papel, limpa.
    writeAttachDraft(conversationId, null);
    setAttachFile("");
    setAttachCaption("");
    setAttachSize("256");
    void poll();
  }

  // Envia um modelo aprovado (fora da janela de 24h). Mostra a bolha na hora.
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? "");
  async function handleTemplate(fd: FormData) {
    const id = String(fd.get("templateId") ?? "");
    const tpl = templates.find((t) => t.id === id);
    if (!tpl) return;
    const tempId = `optimistic-${Date.now()}`;
    const temp: Msg = { id: tempId, direction: "out", kind: "text", body: tpl.bodyText, mediaType: null, fileName: null, status: "queued", statusDetail: null, createdAt: new Date() };
    stickToBottom.current = true;
    setMessages((prev) => [...prev, temp]);
    // Mesmo contrato do texto (§52-56): o modelo pode ser recusado (consentimento
    // retirado, modelo não aprovado, canal caiu) — a bolha mostra o motivo.
    try {
      const res = await sendTemplate(fd);
      if (!res.ok) {
        setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, status: "failed" as MsgStatus, statusDetail: res.detail ?? RETRY_REASON[res.reason] ?? "Falha no envio." } : x)));
      }
    } catch {
      setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, status: "failed" as MsgStatus, statusDetail: "Erro ao enviar. Tente novamente." } : x)));
    }
    void poll();
  }

  const sq = search.trim().toLowerCase();
  searchingRef.current = sq.length > 0;
  const shown = sq ? messages.filter((m) => m.body.toLowerCase().includes(sq)) : messages;

  return (
    <>
      {/* Busca dentro da conversa (spec §556) */}
      <div className="flex items-center gap-2 border-b border-line bg-surface px-3 py-1.5">
        {showSearch ? (
          <>
            <input
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar nesta conversa"
              data-thread-search-input
              className="min-w-0 flex-1 rounded-lg border border-line-strong bg-surface px-3 py-1 text-xs outline-none focus:border-brand"
            />
            <span className="shrink-0 text-[11px] text-faint" data-thread-search-count>
              {sq ? `${shown.length} resultado(s)` : ""}
            </span>
            <button
              type="button"
              onClick={() => { setSearch(""); setShowSearch(false); }}
              className="shrink-0 rounded px-2 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
            >
              Fechar
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setShowSearch(true)}
            data-thread-search-toggle
            className="ml-auto flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
          >
            Buscar na conversa
          </button>
        )}
      </div>
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="flex-1 space-y-2 overflow-y-auto p-5"
        style={{ background: "linear-gradient(180deg,#f4f6fb,#eef2f8)" }}
      >
        {sq && shown.length === 0 ? (
          <div className="py-6 text-center text-xs text-faint">Nenhuma mensagem com “{search.trim()}”.</div>
        ) : null}
        {hasMore && !sq ? (
          <div className="py-1 text-center text-[11px] text-faint">
            {loadingOlder ? "Carregando mensagens..." : "Role para cima para ver o histórico"}
          </div>
        ) : null}
        {shown.map((m) => (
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
              {m.direction === "out" && m.status === "failed" ? (
                <div className="mt-1 flex items-center justify-end gap-2 text-[10px] text-white/90">
                  <span title={m.statusDetail ?? undefined}>{m.statusDetail ?? "Falha no envio"}</span>
                  {/* Reenviar só numa linha já gravada (tem id real). A bolha otimista
                      recusada (consentimento/janela) mostra o motivo sem reenvio: o
                      reenvio não ajudaria e não há mensagem persistida para repetir. */}
                  {!m.id.startsWith("optimistic-") ? (
                    <button
                      type="button"
                      data-retry={m.id}
                      onClick={() => retry(m.id)}
                      className="rounded-full bg-white/20 px-2 py-0.5 font-semibold transition-colors hover:bg-white/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
                    >
                      Reenviar
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      <div className="border-t border-line bg-surface">
        {/* Mensagens agendadas pendentes (§2b): visível mesmo fora da janela,
            para o operador poder cancelar antes de disparar. */}
        {scheduled.length > 0 ? (
          <div data-scheduled-list className="border-b border-line bg-warn-50 px-4 py-2 text-xs text-warn">
            <p className="mb-1 font-semibold">Mensagens agendadas</p>
            <ul className="space-y-1">
              {scheduled.map((s) => (
                <li key={s.id} data-scheduled={s.id}>
                  {editingId === s.id ? (
                    <form action={editScheduledMessage} data-edit-scheduled-form={s.id} className="anim-field flex flex-col gap-1 rounded-lg border border-warn/30 bg-surface p-2">
                      <input type="hidden" name="id" value={s.id} />
                      <input type="hidden" name="conversationId" value={conversationId} />
                      <textarea
                        name="body"
                        required
                        rows={2}
                        value={editBody}
                        onChange={(e) => setEditBody(e.target.value)}
                        data-edit-scheduled-body
                        className="w-full rounded-lg border border-line-strong bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-brand"
                      />
                      <input
                        type="datetime-local"
                        name="runAt"
                        required
                        min={localMin()}
                        value={editAt}
                        onChange={(e) => setEditAt(e.target.value)}
                        data-edit-scheduled-at
                        className="w-full rounded-lg border border-line-strong bg-surface px-2 py-1 text-xs text-ink outline-none focus:border-brand"
                      />
                      <div className="flex justify-end gap-2">
                        <button type="button" onClick={() => setEditingId(null)} className="rounded px-2 py-0.5 font-medium text-warn transition-colors hover:bg-warn-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-warn">Cancelar</button>
                        <SubmitButton className="btn btn-xs btn-wa" pendingLabel="Salvando..." data-edit-scheduled-save={s.id}>Salvar</SubmitButton>
                      </div>
                    </form>
                  ) : (
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium">{new Date(s.runAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}</span>
                        {" · "}{s.body}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          data-edit-scheduled={s.id}
                          onClick={() => { setEditingId(s.id); setEditBody(s.body); setEditAt(toLocalInput(new Date(s.runAt))); }}
                          className="rounded px-2 py-0.5 font-medium text-warn transition-colors hover:bg-warn-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-warn"
                        >
                          Editar
                        </button>
                        <form action={cancelScheduledMessage}>
                          <input type="hidden" name="id" value={s.id} />
                          <input type="hidden" name="conversationId" value={conversationId} />
                          <SubmitButton className="rounded px-2 py-0.5 font-medium text-warn transition-colors hover:bg-warn-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-warn" pendingLabel="..." data-cancel-scheduled={s.id}>Cancelar</SubmitButton>
                        </form>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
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
                <a href="/configuracoes/whatsapp/modelos" className="link font-semibold">Criar um modelo</a>.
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
                <SubmitButton className="btn btn-sm btn-wa shrink-0 rounded-full px-4" pendingLabel="Enviando...">Enviar modelo</SubmitButton>
              </form>
            )}
          </div>
        ) : (
          <>
        {qualification ? (
          <div className="anim-field flex items-start gap-2 bg-accent-50 px-4 py-2 text-xs text-accent">
            <IconSparkles className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>
              <span className="font-semibold">IA:</span> {qualification}
            </span>
          </div>
        ) : null}
        {notConfigured ? (
          <div className="anim-field bg-warn-50 px-4 py-2 text-xs text-warn">
            Conecte uma chave de IA para sugestões automáticas (ver aba Inteligência).
          </div>
        ) : null}
        {aiError ? (
          <div className="anim-field flex items-center justify-between gap-2 bg-danger-50 px-4 py-2 text-xs text-danger" role="alert">
            <span>{aiError}</span>
            <button
              type="button"
              onClick={askAi}
              disabled={aiPending}
              aria-busy={aiPending}
              data-pending={aiPending ? "" : undefined}
              className="shrink-0 rounded-md px-2 py-1 font-semibold underline underline-offset-2 transition-colors hover:bg-danger/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger focus-visible:ring-inset disabled:opacity-60"
            >
              {aiPending ? "Tentando…" : "Tentar novamente"}
            </button>
          </div>
        ) : null}
        <div className="relative">
          {showQR ? (
            <div id={qrPanelId} data-testid="qr-panel" className="anim-pop origin-bottom-left absolute bottom-full left-0 z-20 mb-2 max-h-72 w-[20rem] max-w-[90vw] overflow-y-auto rounded-xl border border-line bg-surface p-2 shadow-[var(--shadow-lift)]">
              <input
                autoFocus
                value={qrSearch}
                onChange={(e) => setQrSearch(e.target.value)}
                placeholder="Buscar resposta rápida"
                className="mb-2 w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand"
              />
              {qrFiltered.length === 0 ? (
                <p className="px-2 py-3 text-center text-xs text-faint">
                  {qrSearch.trim() ? `Nenhuma resposta rápida com “${qrSearch.trim()}”.` : "Nenhuma resposta rápida."}
                </p>
              ) : (
                <ul className="space-y-1">
                  {qrFiltered.map((r) => (
                    <li key={r.id}>
                      <button type="button" data-qr={r.shortcut} onClick={() => insertReply(r.text)} className="block w-full rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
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
            <div id={attachPanelId} data-attach-panel className="anim-pop origin-bottom-left absolute bottom-full left-0 z-20 mb-2 w-[22rem] max-w-[90vw] rounded-xl border border-line bg-surface p-3 shadow-[var(--shadow-lift)]">
              <p className="mb-2 text-xs font-semibold text-ink">Anexar arquivo</p>
              <form action={handleAttach} className="space-y-2">
                <input type="hidden" name="conversationId" value={conversationId} />
                <input name="fileName" required value={attachFile} onChange={(e) => { setAttachFile(e.target.value); persistAttach({ fileName: e.target.value, caption: attachCaption, sizeKb: attachSize }); }} placeholder="Ex.: receita.pdf, exame.jpg, audio.ogg" className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand" />
                <input name="caption" value={attachCaption} onChange={(e) => { setAttachCaption(e.target.value); persistAttach({ fileName: attachFile, caption: e.target.value, sizeKb: attachSize }); }} placeholder="Legenda (opcional)" className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand" />
                <input name="sizeKb" type="number" min={0} value={attachSize} onChange={(e) => { setAttachSize(e.target.value); persistAttach({ fileName: attachFile, caption: attachCaption, sizeKb: e.target.value }); }} className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand" />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowAttach(false)} className="btn btn-xs btn-ghost">Cancelar</button>
                  <SubmitButton className="btn btn-xs btn-wa" pendingLabel="Enviando...">Enviar arquivo</SubmitButton>
                </div>
                <p className="text-[10px] text-faint">Imagem, áudio ou documento (até 20 MB). O arquivo fica guardado na conta da clínica.</p>
              </form>
            </div>
          ) : null}
          {showSchedule ? (
            <div id={schedPanelId} data-schedule-panel className="anim-pop origin-bottom-left absolute bottom-full left-0 z-20 mb-2 w-[24rem] max-w-[90vw] rounded-xl border border-line bg-surface p-3 shadow-[var(--shadow-lift)]">
              <p className="mb-2 text-xs font-semibold text-ink">Agendar envio</p>
              <form action={scheduleMessage} className="space-y-2">
                <input type="hidden" name="conversationId" value={conversationId} />
                <textarea
                  name="body"
                  required
                  rows={3}
                  value={schedText}
                  onChange={(e) => setSchedText(e.target.value)}
                  data-schedule-body
                  placeholder="Mensagem a enviar depois"
                  className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand"
                />
                <input type="datetime-local" name="runAt" required min={localMin()} data-schedule-at className="w-full rounded-lg border border-line-strong bg-surface px-3 py-1.5 text-xs outline-none focus:border-brand" />
                <div className="flex justify-end gap-2">
                  <button type="button" onClick={() => setShowSchedule(false)} className="btn btn-xs btn-ghost">Cancelar</button>
                  <SubmitButton className="btn btn-xs btn-wa" pendingLabel="Agendando...">Agendar envio</SubmitButton>
                </div>
                <p className="text-[10px] text-faint">Dispara no horário escolhido, respeitando a janela de 24h no WhatsApp. Pode cancelar antes.</p>
              </form>
            </div>
          ) : null}
        </div>
        <form ref={formRef} action={handleSend} className="flex flex-wrap items-center gap-2 p-3">
          <input type="hidden" name="conversationId" value={conversationId} />
          <button
            type="button"
            onClick={askAi}
            disabled={aiPending}
            aria-busy={aiPending || undefined}
            data-pending={aiPending ? "" : undefined}
            title="Sugerir resposta com IA"
            className="flex shrink-0 items-center gap-1 rounded-full border border-accent/40 px-3 py-2 text-xs font-semibold text-accent transition-colors hover:bg-accent-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent disabled:opacity-60"
          >
            <IconSparkles className="h-3.5 w-3.5" /> {aiPending ? "..." : "IA"}
          </button>
          {quickReplies.length > 0 ? (
            <button
              type="button"
              data-testid="qr-toggle"
              onClick={() => setShowQR((v) => !v)}
              title="Respostas rápidas"
              aria-haspopup="true"
              aria-expanded={showQR}
              aria-controls={showQR ? qrPanelId : undefined}
              className="flex shrink-0 items-center gap-1 rounded-full border border-line-strong px-3 py-2 text-xs font-semibold text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
            >
              Respostas
            </button>
          ) : null}
          <button
            type="button"
            data-attach-toggle
            onClick={() => setShowAttach((v) => !v)}
            title="Anexar arquivo"
            aria-haspopup="true"
            aria-expanded={showAttach}
            aria-controls={showAttach ? attachPanelId : undefined}
            className="flex shrink-0 items-center gap-1 rounded-full border border-line-strong px-3 py-2 text-xs font-semibold text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
          >
            Anexar
          </button>
          <button
            type="button"
            data-schedule-toggle
            onClick={() => { setSchedText(inputRef.current?.value ?? ""); setShowSchedule((v) => !v); }}
            title="Agendar envio"
            aria-haspopup="true"
            aria-expanded={showSchedule}
            aria-controls={showSchedule ? schedPanelId : undefined}
            className="flex shrink-0 items-center gap-1 rounded-full border border-line-strong px-3 py-2 text-xs font-semibold text-muted transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand"
          >
            Agendar
          </button>
          <input
            ref={inputRef}
            name="body"
            required
            autoComplete="off"
            onChange={saveDraft}
            placeholder="Escreva uma mensagem"
            className="min-w-[10rem] flex-1 rounded-full border border-line-strong bg-surface px-4 py-2.5 text-sm outline-none transition-all focus:border-brand focus:ring-4 focus:ring-brand-50"
          />
          <button
            type="submit"
            disabled={sending}
            aria-busy={sending || undefined}
            data-pending={sending ? "" : undefined}
            className="btn btn-sm btn-wa shrink-0 rounded-full px-4 disabled:opacity-70 sm:px-5"
          >
            {sending ? <Spinner className="mr-1" /> : null}
            {sending ? "Enviando..." : "Enviar"}
          </button>
        </form>
          </>
        )}
      </div>
    </>
  );
}
