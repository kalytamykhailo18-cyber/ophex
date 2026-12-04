"use client";

import { useEffect } from "react";
import Lenis from "lenis";

/**
 * Lenis momentum/inertia smooth scrolling — landing page only.
 * The app (dashboard, agenda, etc.) keeps native crisp scrolling, which is
 * better for data entry; only the marketing page gets the "buttery" feel.
 *
 * - autoRaf: Lenis drives its own requestAnimationFrame loop.
 * - anchors: nav links (#recursos, #precos, ...) glide via Lenis. Lenis reads
 *   the `scroll-padding-top: 5rem` set on <html> and offsets automatically, so
 *   sections land below the fixed 64px header without a manual offset.
 * - Respects prefers-reduced-motion: we never start Lenis, so the browser's
 *   instant native scrolling is used instead.
 * - Lenis adds `.lenis.lenis-smooth` to <html>; globals.css uses that to turn
 *   off native `scroll-behavior: smooth` only while Lenis is active.
 */
export default function SmoothScroll() {
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const lenis = new Lenis({
      duration: 1.1,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      autoRaf: true,
      smoothWheel: true,
      anchors: true,
    });

    return () => lenis.destroy();
  }, []);

  return null;
}
