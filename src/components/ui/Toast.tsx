"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

// Sistema de avisos (toasts) global. Dá retorno imediato ao usuário depois de
// uma ação: sucesso, erro ou informação. Os avisos são anunciados por leitores
// de tela por meio de regiões aria-live (polite para sucesso/info, assertive
// para erro) e somem sozinhos depois de alguns segundos.

export type ToastKind = "success" | "error" | "info";

// Ação opcional no aviso (ex.: "Desfazer" depois de uma mudança reversível,
// spec §146). Ao clicar, executa onClick e fecha o aviso.
export type ToastAction = { label: string; onClick: () => void };

type Toast = {
  id: number;
  kind: ToastKind;
  message: string;
  action?: ToastAction;
};

type ToastInput = string | { message: string; kind?: ToastKind; duration?: number; action?: ToastAction };

type ToastApi = {
  toast: (input: ToastInput, kind?: ToastKind) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
};

const ToastContext = createContext<ToastApi | null>(null);

const DEFAULT_DURATION = 4500;
const ERROR_DURATION = 7000;

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    // Fora do provider não quebramos a página: apenas não há aviso visual.
    return {
      toast: () => {},
      success: () => {},
      error: () => {},
      info: () => {},
    };
  }
  return ctx;
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map());
  const seq = useRef(0);

  const dismiss = useCallback((id: number) => {
    setToasts((list) => list.filter((t) => t.id !== id));
    const handle = timers.current.get(id);
    if (handle) {
      clearTimeout(handle);
      timers.current.delete(id);
    }
  }, []);

  const push = useCallback(
    (input: ToastInput, kindArg?: ToastKind) => {
      const normalized =
        typeof input === "string" ? { message: input, kind: kindArg } : input;
      const message = normalized.message?.trim();
      if (!message) return;
      const kind: ToastKind = normalized.kind ?? kindArg ?? "info";
      const action = typeof input === "object" ? input.action : undefined;
      const duration =
        (typeof input === "object" && input.duration) ||
        // Um aviso com ação (ex.: "Desfazer") fica mais tempo para dar tempo de clicar.
        (action ? 8000 : kind === "error" ? ERROR_DURATION : DEFAULT_DURATION);

      const id = ++seq.current;
      setToasts((list) => [...list, { id, kind, message, action }]);
      const handle = setTimeout(() => dismiss(id), duration);
      timers.current.set(id, handle);
    },
    [dismiss],
  );

  const api = useRef<ToastApi>({
    toast: push,
    success: (m: string) => push(m, "success"),
    error: (m: string) => push(m, "error"),
    info: (m: string) => push(m, "info"),
  });
  // Mantém as closures atualizadas sem recriar o objeto a cada render.
  api.current.toast = push;
  api.current.success = (m: string) => push(m, "success");
  api.current.error = (m: string) => push(m, "error");
  api.current.info = (m: string) => push(m, "info");

  useEffect(() => {
    const map = timers.current;
    return () => {
      map.forEach((h) => clearTimeout(h));
      map.clear();
    };
  }, []);

  const polite = toasts.filter((t) => t.kind !== "error");
  const assertive = toasts.filter((t) => t.kind === "error");

  return (
    <ToastContext.Provider value={api.current}>
      {children}
      <div
        className="pointer-events-none fixed inset-x-0 bottom-0 z-[70] flex flex-col items-center gap-2 px-4 pb-4 sm:items-end sm:pr-6"
        data-toast-root
      >
        <ToastLane toasts={polite} live="polite" role="status" onDismiss={dismiss} />
        <ToastLane toasts={assertive} live="assertive" role="alert" onDismiss={dismiss} />
      </div>
    </ToastContext.Provider>
  );
}

function ToastLane({
  toasts,
  live,
  role,
  onDismiss,
}: {
  toasts: Toast[];
  live: "polite" | "assertive";
  role: "status" | "alert";
  onDismiss: (id: number) => void;
}) {
  return (
    <div aria-live={live} aria-atomic="false" className="flex w-full flex-col items-center gap-2 sm:items-end">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={role}
          data-toast
          data-toast-kind={t.kind}
          className={[
            "pointer-events-auto flex w-full max-w-sm items-start gap-3 rounded-lg border px-4 py-3 text-sm shadow-lg",
            "animate-[mf-fade-up_.2s_cubic-bezier(0.22,1,0.36,1)]",
            t.kind === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : t.kind === "error"
                ? "border-red-200 bg-red-50 text-red-900"
                : "border-black/10 bg-white text-ink",
          ].join(" ")}
        >
          <span aria-hidden className="mt-0.5 select-none text-base leading-none">
            {t.kind === "success" ? "✓" : t.kind === "error" ? "!" : "i"}
          </span>
          <span className="min-w-0 flex-1 break-words">{t.message}</span>
          {t.action ? (
            <button
              type="button"
              onClick={() => {
                t.action!.onClick();
                onDismiss(t.id);
              }}
              className="pointer-events-auto -my-0.5 shrink-0 rounded px-2 py-0.5 text-sm font-semibold underline underline-offset-2 hover:opacity-80"
            >
              {t.action.label}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="Fechar aviso"
            className="pointer-events-auto -mr-1 -mt-0.5 shrink-0 rounded px-1 text-base leading-none opacity-50 hover:opacity-100"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
