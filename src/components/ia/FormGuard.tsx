"use client";

import { useEffect, useState } from "react";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";

// Guarda de alterações não salvas para um formulário SERVIDOR já renderizado
// (sem convertê-lo em client component). Encontra o <form> pelo id, marca "sujo"
// a cada edição e limpa ao enviar (o rascunho é salvo). Enquanto sujo, o
// UnsavedGuardProvider do app intercepta a navegação por link e o recarregar da
// aba (spec §129-148). Também mostra um aviso inline discreto de "não salvo".
// Usado no editor de agente de IA, cujo formulário de configuração é longo e
// uma navegação acidental descartaria todo o trabalho em silêncio.
export default function FormGuard({ formId }: { formId: string }) {
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);

  useEffect(() => {
    const form = document.getElementById(formId) as HTMLFormElement | null;
    if (!form) return;
    const mark = () => setDirty(true);
    const clear = () => setDirty(false);
    // input/change sobem dos campos até o form; submit = rascunho salvo.
    form.addEventListener("input", mark);
    form.addEventListener("change", mark);
    form.addEventListener("submit", clear);
    return () => {
      form.removeEventListener("input", mark);
      form.removeEventListener("change", mark);
      form.removeEventListener("submit", clear);
    };
  }, [formId]);

  if (!dirty) return null;
  return (
    <span data-unsaved-indicator className="anim-field flex items-center gap-1.5 text-xs font-medium text-warn">
      <span className="h-1.5 w-1.5 rounded-full bg-warn" aria-hidden />
      Alterações não salvas
    </span>
  );
}
