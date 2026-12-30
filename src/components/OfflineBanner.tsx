"use client";

// §13 / regra de UX "Unsaved changes, session, offline": quando o aparelho perde
// a conexão, mostra um aviso NÃO bloqueante (não cobre a tela — a leitura segue
// com os últimos dados já carregados) e BLOQUEIA as gravações com uma mensagem
// clara até reconectar. Sem isto, offline o usuário tentava salvar, o envio batia
// na rede e falhava de forma crua, sem dizer o porquê.

import { useCallback, useEffect, useRef, useState } from "react";
import { useDelayedUnmount } from "@/components/ui/useDelayedUnmount";
import { useToast } from "@/components/ui/Toast";

export default function OfflineBanner() {
  const toast = useToast();
  // Começa "online": no servidor e no primeiro paint assumimos conectado para não
  // piscar o aviso; o efeito corrige no cliente a partir de navigator.onLine.
  const [online, setOnline] = useState(true);
  const { mounted, leaving } = useDelayedUnmount(!online, 200);
  const lastToast = useRef(0);
  const wasOffline = useRef(false);

  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  // Aviso de reconexão (uma vez), para a pessoa saber que pode salvar de novo.
  useEffect(() => {
    if (!online && !wasOffline.current) {
      wasOffline.current = true;
    } else if (online && wasOffline.current) {
      wasOffline.current = false;
      toast.success("Conexão restabelecida.");
    }
  }, [online, toast]);

  // Guarda de gravação: enquanto offline, intercepta no capture o envio de
  // formulários de escrita (qualquer form que não seja method=get — buscas/filtros
  // GET passam) e o cancela com uma mensagem clara, em vez de deixar a gravação
  // falhar crua na rede. Um form pode marcar data-offline-allow para escapar.
  const blockWrites = useCallback(
    (e: SubmitEvent) => {
      const form = e.target as HTMLFormElement | null;
      if (!form || form.tagName !== "FORM") return;
      const method = (form.getAttribute("method") || "").toLowerCase();
      if (method === "get" || form.hasAttribute("data-offline-allow")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const now = Date.now();
      if (now - lastToast.current > 2500) {
        lastToast.current = now;
        toast.error("Sem conexão. Reconecte para salvar — nada foi enviado.");
      }
    },
    [toast],
  );

  useEffect(() => {
    if (online) return;
    document.addEventListener("submit", blockWrites, true);
    return () => document.removeEventListener("submit", blockWrites, true);
  }, [online, blockWrites]);

  if (!mounted) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed inset-x-0 bottom-0 z-[60] flex justify-center px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 ${leaving ? "anim-leave" : "anim-sheet"}`}
      style={{ pointerEvents: "none" }}
    >
      <div
        className="pointer-events-auto flex max-w-md items-center gap-2 rounded-lg border border-warn/40 bg-warn-50 px-3 py-2 text-sm text-warn shadow-lg"
      >
        <span aria-hidden="true" className="inline-block h-2 w-2 shrink-0 rounded-full bg-warn" />
        <span>
          Você está offline. Mostrando os últimos dados carregados; as alterações ficam bloqueadas até reconectar.
        </span>
      </div>
    </div>
  );
}
