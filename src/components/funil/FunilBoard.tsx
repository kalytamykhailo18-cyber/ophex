"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { reorderPatients } from "@/lib/actions/patients";
import { IconChevron } from "@/components/icons";
import { Spinner } from "@/components/ui/SubmitButton";
import { useToast } from "@/components/ui/Toast";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

// Etapa dinâmica do funil (vinda do editor §14.4): chave estável + rótulo + cor.
type StageDef = { key: string; label: string; dot: string; kind?: string };
type Stage = string;

type Tag = { id: string; name: string; color: string };
type Card = {
  id: string;
  name: string;
  source: string | null;
  clinicName: string;
  stage: Stage;
  tags?: Tag[];
};

type DragState = {
  id: string;
  name: string;
  fromStage: Stage;
  pointerId: number;
  startX: number;
  startY: number;
  pointerType: string;
  activated: boolean;
};

function initials(name: string) {
  const p = name.trim().split(/\s+/);
  return ((p[0]?.[0] ?? "") + (p[p.length - 1]?.[0] ?? "")).toUpperCase();
}

const LONG_PRESS_MS = 200; // touch: hold before a card is picked up (so a swipe still scrolls)
const MOVE_SLOP = 8; // mouse: px of movement before a drag starts
const EDGE = 56; // px from an edge where auto-scroll kicks in
const EDGE_SPEED = 16;

// Moves `id` into `toStage` at position `toIndex` among that stage's cards, keeping
// every other card where it is. Within-stage order IS the array order (the render
// filters by stage), so we only need to place the card correctly among its peers.
function reorder(cards: Card[], id: string, toStage: Stage, toIndex: number): Card[] {
  const dragged = cards.find((c) => c.id === id);
  if (!dragged) return cards;
  const without = cards.filter((c) => c.id !== id);
  const moved: Card = { ...dragged, stage: toStage };
  const peers = without.filter((c) => c.stage === toStage);
  if (peers.length === 0) return [...without, moved];
  const clamped = Math.max(0, Math.min(toIndex, peers.length));
  if (clamped >= peers.length) {
    const lastPos = without.indexOf(peers[peers.length - 1]);
    const out = [...without];
    out.splice(lastPos + 1, 0, moved);
    return out;
  }
  const anchorPos = without.indexOf(peers[clamped]);
  const out = [...without];
  out.splice(anchorPos, 0, moved);
  return out;
}

export default function FunilBoard({ initial, stages }: { initial: Card[]; stages: StageDef[] }) {
  const labelOf = useCallback((k: string) => stages.find((s) => s.key === k)?.label ?? k, [stages]);
  const isLostStage = useCallback((k: string) => stages.find((s) => s.key === k)?.kind === "lost", [stages]);
  // Mudança pendente que caiu numa etapa de perda: guardamos o movimento e
  // pedimos o motivo (§442) antes de persistir; cancelar deixa o cartão onde estava.
  const [pendingLoss, setPendingLoss] = useState<{ next: Card[]; movedId: string; toStage: Stage; name: string } | null>(null);
  const [lossReason, setLossReason] = useState("");
  const [cards, setCards] = useState<Card[]>(initial);
  // While dragging, the board renders from this reordered copy so the drop
  // position is visible live; it is null when nothing is being dragged.
  const [preview, setPreview] = useState<Card[] | null>(null);
  const [overStage, setOverStage] = useState<Stage | null>(null);
  const [ghost, setGhost] = useState<{ name: string; x: number; y: number } | null>(null);
  // Card whose move is still being persisted (icon chevron or drop): its controls
  // announce aria-busy and lock out a second click until the server write settles.
  const [busyId, setBusyId] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const toast = useToast();

  const boardRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const overStageRef = useRef<Stage | null>(null);
  const cardsRef = useRef<Card[]>(initial);
  const previewRef = useRef<Card[] | null>(null);
  const pointerPos = useRef({ x: 0, y: 0 });
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoScrollRAF = useRef<number | null>(null);

  // Keep refs in sync so the global pointer handlers never read stale state.
  useEffect(() => {
    setCards(initial);
    cardsRef.current = initial;
  }, [initial]);
  useEffect(() => {
    cardsRef.current = cards;
  }, [cards]);

  const setOver = useCallback((s: Stage | null) => {
    overStageRef.current = s;
    setOverStage(s);
  }, []);

  const setPreviewBoth = useCallback((p: Card[] | null) => {
    previewRef.current = p;
    setPreview(p);
  }, []);

  // Persist a finished move: destination stage + the manual order of that column.
  // Optimistic — the board already shows `next`. On a stage change we confirm with
  // a toast that offers Desfazer (§146); if the server write fails we roll the board
  // back to where it was and tell the user, so a move never silently disappears (§135).
  // `silent` suppresses the confirmation/undo toast (used by Desfazer itself).
  const commit = useCallback(
    (next: Card[], movedId: string, toStage: Stage, opts?: { silent?: boolean; reason?: string }) => {
      const prev = cardsRef.current;
      const moved = prev.find((c) => c.id === movedId);
      const fromStage = moved?.stage;
      setCards(next);
      cardsRef.current = next;
      const ids = next.filter((c) => c.stage === toStage).map((c) => c.id);
      const fd = new FormData();
      fd.set("id", movedId);
      fd.set("stage", toStage);
      fd.set("ids", JSON.stringify(ids));
      if (opts?.reason) fd.set("reason", opts.reason);
      setBusyId(movedId);
      startTransition(async () => {
        try {
          const res = await reorderPatients(fd);
          router.refresh();
          // O servidor pode recusar (etapa de destino sumiu do funil, contato
          // apagado/mesclado em outra aba): desfaz a posição otimista e mostra o
          // motivo, em vez de toastar "movido" sobre algo que não aconteceu (§52).
          if (res && !res.ok) {
            setCards(prev);
            cardsRef.current = prev;
            toast.error(res.error);
            return;
          }
          if (!opts?.silent && moved && fromStage && fromStage !== toStage) {
            toast.toast({
              message: `${moved.name} movido para ${labelOf(toStage)}.`,
              kind: "success",
              action: {
                label: "Desfazer",
                onClick: () => commit(prev, movedId, fromStage, { silent: true }),
              },
            });
          }
        } catch {
          setCards(prev);
          cardsRef.current = prev;
          toast.error("Não foi possível mover o contato. Tente de novo.");
        } finally {
          setBusyId(null);
        }
      });
    },
    // `commit` recurses (Desfazer) — safe, it is assigned by the time onClick fires.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [router, toast, labelOf],
  );

  // Porta de entrada de todo movimento: se o destino é uma etapa de PERDA, pede o
  // motivo antes de persistir (§442); caso contrário, grava direto.
  const requestMove = useCallback(
    (next: Card[], movedId: string, toStage: Stage) => {
      const moved = cardsRef.current.find((c) => c.id === movedId);
      if (moved && moved.stage !== toStage && isLostStage(toStage)) {
        setLossReason("");
        setPendingLoss({ next, movedId, toStage, name: moved.name });
        return;
      }
      commit(next, movedId, toStage);
    },
    [commit, isLostStage],
  );

  // Chevron fallback: send a card one stage over, to the bottom of that column.
  const moveStage = useCallback(
    (id: string, toStage: Stage) => {
      const cur = cardsRef.current.find((c) => c.id === id);
      if (!cur || cur.stage === toStage) return;
      requestMove(reorder(cardsRef.current, id, toStage, Number.MAX_SAFE_INTEGER), id, toStage);
    },
    [requestMove],
  );

  const autoScrollTick = useCallback(() => {
    const board = boardRef.current;
    const drag = dragRef.current;
    if (!board || !drag?.activated) {
      autoScrollRAF.current = null;
      return;
    }
    const r = board.getBoundingClientRect();
    const { x, y } = pointerPos.current;
    if (x < r.left + EDGE) board.scrollLeft -= EDGE_SPEED;
    else if (x > r.right - EDGE) board.scrollLeft += EDGE_SPEED;
    const vh = window.innerHeight;
    if (y < 80) window.scrollBy(0, -EDGE_SPEED);
    else if (y > vh - 80) window.scrollBy(0, EDGE_SPEED);
    autoScrollRAF.current = requestAnimationFrame(autoScrollTick);
  }, []);

  const activate = useCallback(() => {
    const drag = dragRef.current;
    if (!drag || drag.activated) return;
    drag.activated = true;
    if (navigator.vibrate) navigator.vibrate(8);
    setGhost({ name: drag.name, x: pointerPos.current.x, y: pointerPos.current.y });
    setOver(drag.fromStage);
    setPreviewBoth(cardsRef.current);
    if (autoScrollRAF.current == null) autoScrollRAF.current = requestAnimationFrame(autoScrollTick);
  }, [autoScrollTick, setOver, setPreviewBoth]);

  // Block native touch scrolling only once a card is actually being dragged.
  const touchPreventer = useCallback((e: TouchEvent) => {
    if (dragRef.current?.activated) e.preventDefault();
  }, []);

  const cleanup = useCallback(() => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
    dragRef.current = null;
    setGhost(null);
    setOver(null);
    setPreviewBoth(null);
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", onPointerUp);
    document.removeEventListener("touchmove", touchPreventer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Where in the target column would the card land, given the pointer Y? Count the
  // cards (other than the dragged one) whose vertical midpoint sits above the pointer.
  const dropIndexIn = useCallback((col: HTMLElement, y: number, draggedId: string) => {
    const nodes = Array.from(col.querySelectorAll<HTMLElement>("[data-card-id]"));
    let idx = 0;
    for (const node of nodes) {
      if (node.dataset.cardId === draggedId) continue;
      const r = node.getBoundingClientRect();
      if (y > r.top + r.height / 2) idx++;
    }
    return idx;
  }, []);

  const onPointerMove = useCallback(
    (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      pointerPos.current = { x: e.clientX, y: e.clientY };
      const dist = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);

      if (!drag.activated) {
        if (drag.pointerType === "mouse" || drag.pointerType === "pen") {
          if (dist > MOVE_SLOP) activate();
        } else if (dist > 12) {
          // Touch moved before the long-press fired: treat as a scroll, abort the drag.
          cleanup();
        }
        return;
      }

      setGhost({ name: drag.name, x: e.clientX, y: e.clientY });
      const el = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
      const col = el?.closest<HTMLElement>("[data-stage]");
      const stage = (col?.dataset.stage as Stage | undefined) ?? null;
      if (stage !== overStageRef.current) setOver(stage);

      if (col && stage) {
        const index = dropIndexIn(col, e.clientY, drag.id);
        setPreviewBoth(reorder(cardsRef.current, drag.id, stage, index));
      } else {
        // Outside any column: show the card back in its original place.
        setPreviewBoth(cardsRef.current);
      }
    },
    [activate, cleanup, dropIndexIn, setOver, setPreviewBoth],
  );

  const onPointerUp = useCallback(() => {
    const drag = dragRef.current;
    const target = overStageRef.current;
    const next = previewRef.current;
    if (drag?.activated && target && next) {
      // Persist only if the preview actually changed the order/stage.
      const changed = next.some((c, i) => c.id !== cardsRef.current[i]?.id || c.stage !== cardsRef.current[i]?.stage);
      if (changed) {
        // cleanup() first so the drag visuals end before a possible loss-reason dialog.
        cleanup();
        requestMove(next, drag.id, target);
        return;
      }
    }
    cleanup();
  }, [cleanup, requestMove]);

  const startDrag = useCallback(
    (e: React.PointerEvent, card: Card) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      // Let the patient link and the chevron buttons handle their own taps/clicks.
      if ((e.target as HTMLElement).closest("a,button")) return;
      dragRef.current = {
        id: card.id,
        name: card.name,
        fromStage: card.stage,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        pointerType: e.pointerType,
        activated: false,
      };
      pointerPos.current = { x: e.clientX, y: e.clientY };
      if (e.pointerType !== "mouse") {
        longPressTimer.current = setTimeout(activate, LONG_PRESS_MS);
      }
      document.addEventListener("pointermove", onPointerMove, { passive: false });
      document.addEventListener("pointerup", onPointerUp);
      document.addEventListener("pointercancel", onPointerUp);
      document.addEventListener("touchmove", touchPreventer, { passive: false });
    },
    [activate, onPointerMove, onPointerUp, touchPreventer],
  );

  // Safety: drop all listeners if the board unmounts mid-drag.
  useEffect(() => cleanup, [cleanup]);

  const view = preview ?? cards;

  return (
    <>
      <div
        ref={boardRef}
        // Desktop: uma coluna por etapa (não um grid fixo de 5). Um funil pode ter
        // qualquer número de etapas (editor §14.4); com grid-cols-5 fixo, 6+ etapas
        // quebravam para uma segunda linha e menos de 5 deixavam espaço morto à
        // direita. repeat(N, ...) alinha sempre uma linha só; com muitas etapas as
        // colunas respeitam uma largura mínima e o quadro rola na horizontal.
        className="flex snap-x snap-mandatory gap-4 overflow-x-auto pb-2 lg:grid lg:snap-none lg:pb-0 lg:[grid-template-columns:repeat(var(--funil-cols),minmax(180px,1fr))]"
        style={{ ...(ghost ? { userSelect: "none" } : {}), "--funil-cols": String(stages.length) } as React.CSSProperties}
      >
        {stages.map((sd, i) => {
          const stage = sd.key;
          const items = view.filter((c) => c.stage === stage);
          const prev = stages[i - 1]?.key;
          const next = stages[i + 1]?.key;
          const isOver = overStage === stage;
          return (
            <div
              key={stage}
              data-stage={stage}
              className={`flex w-[82%] shrink-0 snap-start flex-col rounded-2xl border p-2.5 transition-colors sm:w-[47%] lg:w-auto lg:shrink ${
                isOver ? "border-brand bg-brand-50 ring-2 ring-brand-100" : "border-line bg-surface-2"
              }`}
            >
              <div className="mb-2.5 flex items-center justify-between px-1.5 pt-1">
                <span className="flex items-center gap-2 text-[12px] font-semibold text-ink">
                  <span className={`h-2 w-2 rounded-full ${sd.dot}`} />
                  {sd.label}
                </span>
                <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-bold text-muted shadow-[var(--shadow-card)]">
                  {items.length}
                </span>
              </div>

              <div className="stagger-cards space-y-2">
                {items.map((p) => {
                  const dragging = ghost != null && dragRef.current?.id === p.id;
                  return (
                    <div
                      key={p.id}
                      data-card-id={p.id}
                      onPointerDown={(e) => startDrag(e, p)}
                      style={{ touchAction: "pan-y" }}
                      className={`group cursor-grab touch-pan-y select-none rounded-xl border bg-surface p-3 shadow-[var(--shadow-card)] transition-all hover:border-line-strong hover:shadow-[var(--shadow-lift)] active:cursor-grabbing ${
                        dragging ? "border-dashed border-brand bg-brand-50/60 opacity-60" : "border-line"
                      }`}
                    >
                      <a href={`/pacientes/${p.id}`} className="flex items-center gap-2.5" draggable={false}>
                        <span className="avatar h-8 w-8 text-[11px]">{initials(p.name)}</span>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink group-hover:text-brand" title={p.name}>
                          {p.name}
                        </span>
                      </a>
                      <div className="mt-1.5 truncate pl-[42px] text-[11px] text-faint" title={p.source ? p.source : p.clinicName}>
                        {p.source ? p.source : p.clinicName}
                      </div>
                      {p.tags && p.tags.length > 0 ? (
                        <div className="mt-1.5 flex flex-wrap gap-1 pl-[42px]" data-card-tags>
                          {p.tags.map((t) => (
                            <span key={t.id} className="rounded-full px-1.5 py-0.5 text-[10px] font-medium text-white" style={{ backgroundColor: t.color }}>{t.name}</span>
                          ))}
                        </div>
                      ) : null}
                      <div className="mt-2.5 flex items-center justify-between border-t border-line pt-2">
                        {prev ? (
                          <button
                            type="button"
                            onClick={() => moveStage(p.id, prev)}
                            disabled={busyId === p.id}
                            aria-busy={busyId === p.id || undefined}
                            data-pending={busyId === p.id ? "" : undefined}
                            title={`Mover para ${labelOf(prev)}`}
                            aria-label={`Mover ${p.name} para ${labelOf(prev)}`}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-line text-faint transition-colors hover:border-brand-100 hover:bg-brand-50 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand disabled:opacity-50"
                          >
                            {busyId === p.id ? <Spinner className="h-4 w-4" /> : <IconChevron className="h-4 w-4 rotate-180" />}
                          </button>
                        ) : (
                          <span className="h-8 w-8" />
                        )}
                        {next ? (
                          <button
                            type="button"
                            onClick={() => moveStage(p.id, next)}
                            disabled={busyId === p.id}
                            aria-busy={busyId === p.id || undefined}
                            data-pending={busyId === p.id ? "" : undefined}
                            title={`Mover para ${labelOf(next)}`}
                            aria-label={`Mover ${p.name} para ${labelOf(next)}`}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-line text-faint transition-colors hover:border-brand-100 hover:bg-brand-50 hover:text-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand disabled:opacity-50"
                          >
                            {busyId === p.id ? <Spinner className="h-4 w-4" /> : <IconChevron className="h-4 w-4" />}
                          </button>
                        ) : (
                          <span className="h-8 w-8" />
                        )}
                      </div>
                    </div>
                  );
                })}
                {items.length === 0 ? (
                  <div
                    className={`rounded-xl border border-dashed py-6 text-center text-[11px] transition-colors ${
                      isOver ? "border-brand text-brand" : "border-line-strong text-faint"
                    }`}
                  >
                    {isOver ? "Solte aqui" : "Vazio"}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {ghost ? (
        <div
          className="pointer-events-none fixed z-50 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2.5 rounded-xl border border-brand bg-surface px-3 py-2 shadow-[var(--shadow-lift)]"
          style={{ left: ghost.x, top: ghost.y, maxWidth: "70vw" }}
        >
          <span className="avatar h-8 w-8 text-[11px]">{initials(ghost.name)}</span>
          <span className="truncate text-sm font-medium text-ink">{ghost.name}</span>
        </div>
      ) : null}

      {/* Motivo da perda ao mover para uma etapa de perda (§442): alimenta o
          relatório de perdas por motivo. Cancelar deixa o cartão onde estava. */}
      <ConfirmDialog
        open={!!pendingLoss}
        danger
        title="Marcar como perdido?"
        description={
          pendingLoss
            ? `${pendingLoss.name} vai para "${labelOf(pendingLoss.toStage)}". Informe o motivo da perda (opcional) para o relatório.`
            : undefined
        }
        confirmLabel="Marcar como perdido"
        onConfirm={() => {
          if (!pendingLoss) return;
          commit(pendingLoss.next, pendingLoss.movedId, pendingLoss.toStage, { reason: lossReason.trim() || undefined });
          setPendingLoss(null);
        }}
        onClose={() => setPendingLoss(null)}
      >
        <div>
          <label htmlFor="funil-loss-reason" className="label">Motivo da perda</label>
          <input
            id="funil-loss-reason"
            list="funil-loss-reasons"
            value={lossReason}
            onChange={(e) => setLossReason(e.target.value)}
            maxLength={120}
            placeholder="Ex.: Preço, sem resposta..."
            className="input w-full"
            data-loss-reason-input
          />
          <datalist id="funil-loss-reasons">
            <option value="Preço" />
            <option value="Sem resposta" />
            <option value="Escolheu concorrente" />
            <option value="Fora da área de atuação" />
            <option value="Desistiu do tratamento" />
          </datalist>
        </div>
      </ConfirmDialog>
    </>
  );
}
