"use client";

import { useEffect, useState } from "react";

// Dica do atalho da paleta de comandos com o modificador correto por plataforma:
// "⌘K" no Mac, "Ctrl K" no resto. O handler aceita metaKey||ctrlKey, mas a dica era
// fixa em "⌘K" — enganosa para quem usa Windows/Linux (a maioria numa clínica).
// SSR e 1º render do cliente usam ⌘K (sem divergência de hidratação); um efeito
// pós-montagem troca para "Ctrl K" quando a plataforma não é Apple.
export function CmdKHint({ className }: { className?: string }) {
  const [mac, setMac] = useState(true);
  useEffect(() => {
    setMac(/Mac|iPhone|iPad|iPod/i.test(navigator.userAgent));
  }, []);
  return <kbd className={`font-sans ${className ?? ""}`}>{mac ? "⌘K" : "Ctrl K"}</kbd>;
}
