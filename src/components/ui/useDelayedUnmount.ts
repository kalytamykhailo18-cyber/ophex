"use client";

import { useEffect, useRef, useState } from "react";

// Mantém um overlay montado por um breve instante depois que `open` vira false,
// para que a animação de SAÍDA (anim-*-out) consiga tocar antes de o elemento
// sair do DOM (diretriz de overlays "entra e sai"). Enquanto `leaving` é true o
// pai deve aplicar a classe de saída correspondente.
//
// Retorna:
//  - mounted: se o elemento ainda deve ser renderizado (true durante a saída).
//  - leaving: true enquanto a animação de saída está tocando.
//
// Respeita prefers-reduced-motion: quando o usuário pede menos movimento,
// desmonta na hora (sem segurar o elemento), já que não há animação para ver.
export function useDelayedUnmount(open: boolean, exitMs = 180): { mounted: boolean; leaving: boolean } {
  const [mounted, setMounted] = useState(open);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }

    if (open) {
      setMounted(true);
      setLeaving(false);
      return;
    }

    // Já estava desmontado: nada a animar.
    if (!mounted) {
      setLeaving(false);
      return;
    }

    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (reduce || exitMs <= 0) {
      setLeaving(false);
      setMounted(false);
      return;
    }

    setLeaving(true);
    timer.current = setTimeout(() => {
      setLeaving(false);
      setMounted(false);
      timer.current = null;
    }, exitMs);

    return () => {
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
    };
  }, [open, exitMs, mounted]);

  return { mounted, leaving };
}
