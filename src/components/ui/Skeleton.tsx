import type { CSSProperties } from "react";

// Placeholder de carregamento (§133). Um bloco com brilho (classe .skeleton no
// globals.css) que respeita prefers-reduced-motion. `aria-hidden` porque o
// container de loading já anuncia "carregando" para leitores de tela.
export function Skeleton({ className = "", style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden="true" className={`skeleton ${className}`} style={style} />;
}
