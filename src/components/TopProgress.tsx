"use client";

// Barra de progresso de topo: feedback de carregamento para QUALQUER navegação
// (menu lateral, abas do topo, links dentro da página), além do indicador por item
// do menu. Mostra um fio animado no topo assim que um link interno é clicado e o
// recolhe quando a rota termina de trocar (pathname/searchParams mudam). Cobre o
// caso que faltava: "não vejo status de carregamento ao clicar numa aba".
//
// Observação de App Router: um loading.tsx no nível do grupo reaparece só ao
// ENTRAR no grupo; entre páginas irmãs o React mantém a tela anterior durante a
// transição, então esta barra (e o spinner por item) é o sinal de carregamento
// na troca de abas.

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export default function TopProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [active, setActive] = useState(false);
  const [width, setWidth] = useState(0);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const clearTimers = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
  };

  // Começa a barra ao clicar num link interno que vai navegar de fato.
  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.("a") as HTMLAnchorElement | null;
      if (!a) return;
      const href = a.getAttribute("href");
      if (!href || href.startsWith("#") || a.target === "_blank" || a.hasAttribute("download")) return;
      // Só mesmo domínio e destino diferente do atual.
      let url: URL;
      try { url = new URL(a.href, window.location.href); } catch { return; }
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return;
      start();
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function start() {
    clearTimers();
    setActive(true);
    setWidth(8);
    // Avança gradualmente até ~90% (nunca completa sozinha — a chegada da rota fecha).
    const steps = [120, 320, 650, 1100, 1900];
    const targets = [25, 45, 65, 80, 90];
    steps.forEach((ms, i) => timers.current.push(setTimeout(() => setWidth((w) => Math.max(w, targets[i])), ms)));
    // Rede de segurança: some depois de um tempo mesmo sem sinal de término.
    timers.current.push(setTimeout(() => finish(), 12000));
  }

  function finish() {
    clearTimers();
    setWidth(100);
    timers.current.push(setTimeout(() => { setActive(false); setWidth(0); }, 220));
  }

  // Rota trocou → navegação concluída → completa e recolhe.
  const nav = `${pathname}?${searchParams?.toString() ?? ""}`;
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) { firstRender.current = false; return; }
    finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav]);

  useEffect(() => () => clearTimers(), []);

  if (!active && width === 0) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-0.5">
      <div
        className="h-full bg-brand shadow-[0_0_8px_var(--color-brand,#2563eb)] transition-[width,opacity] duration-200 ease-out"
        style={{ width: `${width}%`, opacity: active ? 1 : 0 }}
      />
    </div>
  );
}
