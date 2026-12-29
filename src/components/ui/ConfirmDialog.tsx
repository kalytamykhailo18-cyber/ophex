"use client";

import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { Spinner } from "@/components/ui/SubmitButton";
import { useFocusTrap } from "@/components/ui/useFocusTrap";
import { useDelayedUnmount } from "@/components/ui/useDelayedUnmount";

// Diálogo de confirmação acessível para ações destrutivas ou sensíveis
// (spec §137): nomeia o alvo e a consequência, confirma mostrando carregando,
// cancelar fecha sem mudar nada. Prende o foco, devolve o foco ao fechar,
// Esc e clique no fundo cancelam (exceto enquanto está processando).
//
// Controlado pelo pai: ele mantém `open` e trata onConfirm/onClose. Campos
// extras (ex.: um motivo) entram como children.
export default function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirmar",
  cancelLabel = "Cancelar",
  danger = false,
  pending = false,
  onConfirm,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: React.ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef<HTMLElement | null>(null);
  // Ids únicos (podem coexistir dois diálogos no DOM durante a animação de saída):
  // leitor de tela anuncia o título E a consequência (aria-describedby) ao abrir.
  const uid = useId();
  const titleId = `confirm-dialog-title-${uid}`;
  const descId = `confirm-dialog-desc-${uid}`;
  // Segura o diálogo montado por um instante no fechamento p/ tocar a saída.
  const { mounted, leaving } = useDelayedUnmount(open);

  // Ao abrir: guarda o foco atual e move o foco para o botão confirmar.
  // Ao fechar: devolve o foco ao elemento que abriu o diálogo.
  useEffect(() => {
    if (!open) return;
    restoreFocus.current = (document.activeElement as HTMLElement) ?? null;
    const t = setTimeout(() => confirmRef.current?.focus(), 0);
    return () => {
      clearTimeout(t);
      restoreFocus.current?.focus?.();
    };
  }, [open]);

  // Tab fica preso dentro do diálogo (hook compartilhado).
  useFocusTrap(open, panelRef);

  // Esc cancela, exceto enquanto processa.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape" && !pending) {
        e.preventDefault();
        onClose();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, pending, onClose]);

  if ((!open && !mounted) || typeof document === "undefined") return null;

  return createPortal(
    <div
      className={`fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4 ${
        leaving ? "anim-backdrop-out pointer-events-none" : "anim-backdrop"
      }`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !pending && !leaving) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        aria-hidden={leaving || undefined}
        className={`w-full max-w-md rounded-t-2xl border border-line bg-surface p-5 shadow-xl sm:rounded-2xl ${
          leaving ? "anim-dialog-out" : "anim-dialog"
        }`}
      >
        <h2 id={titleId} className="text-base font-semibold text-ink">{title}</h2>
        {description ? <div id={descId} className="mt-2 text-sm text-muted">{description}</div> : null}
        {children ? <div className="mt-3">{children}</div> : null}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button type="button" onClick={onClose} disabled={pending} className="btn btn-sm btn-ghost">
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            disabled={pending}
            aria-busy={pending || undefined}
            data-pending={pending ? "" : undefined}
            className={`btn btn-sm ${danger ? "btn-danger" : "btn-primary"}`}
          >
            {pending ? <Spinner className="mr-2" /> : null}
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
