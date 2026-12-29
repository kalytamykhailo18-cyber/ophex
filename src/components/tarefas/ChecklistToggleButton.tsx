"use client";

import { useFormStatus } from "react-dom";
import { Spinner } from "@/components/ui/SubmitButton";
import { IconCheck } from "@/components/icons";

// Botão de marcar/desmarcar um item do checklist da tarefa. A linha inteira é o
// alvo de clique. Como a ação roda no servidor e revalida, sem feedback o clique
// parecia não responder; aqui usamos useFormStatus (precisa estar dentro do
// <form action>) para, enquanto envia, trocar o quadradinho por um indicador
// girando e desabilitar o botão (evita duplo clique), sem mudar o layout da linha.
export default function ChecklistToggleButton({ done, label }: { done: boolean; label: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      aria-busy={pending || undefined}
      data-pending={pending ? "" : undefined}
      className="group/chk flex w-full items-center gap-2 rounded text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand disabled:cursor-wait"
      aria-label={`Marcar "${label}" como ${done ? "não concluído" : "concluído"}`}
    >
      <span
        aria-hidden
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded border transition-colors ${
          done ? "border-brand bg-brand text-white" : "border-line-strong text-brand group-hover/chk:border-brand"
        }`}
      >
        {pending ? <Spinner className="h-3 w-3" /> : done ? <IconCheck className="h-3 w-3" /> : null}
      </span>
      <span className={done ? "text-sm text-faint line-through" : "text-sm text-ink group-hover/chk:text-brand"}>{label}</span>
    </button>
  );
}
