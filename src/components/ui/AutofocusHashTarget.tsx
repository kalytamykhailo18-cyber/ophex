"use client";

import { useEffect } from "react";

// Quando se chega a uma página pela âncora #<id> (ex.: a ação "Novo paciente"
// da paleta de comandos leva a /pacientes#novo), foca o primeiro campo editável
// do formulário para digitar na hora — completa o fluxo de criação por teclado.
// Fica inerte em visitas normais (sem o hash), então não atrapalha nada.
export default function AutofocusHashTarget({ id }: { id: string }) {
  useEffect(() => {
    if (typeof window === "undefined" || window.location.hash !== `#${id}`) return;
    const host = document.getElementById(id);
    const field = host?.querySelector<HTMLElement>(
      "input:not([type=hidden]):not([disabled]), textarea:not([disabled]), select:not([disabled])",
    );
    field?.focus();
  }, [id]);
  return null;
}
