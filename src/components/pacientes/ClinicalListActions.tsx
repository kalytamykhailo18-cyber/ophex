"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { toggleProblem, toggleMedication } from "@/lib/actions/clinical";
import { useToast } from "@/components/ui/Toast";
import { Spinner } from "@/components/ui/SubmitButton";
import { IconCheck } from "@/components/icons";

// Alterna o estado de um problema (ativo/resolvido) ou de uma medicação
// (em uso/suspensa) direto na lista do prontuário. Antes era um <form action>
// simples sem retorno nenhum; agora dá estado de carregando (sem clique duplo),
// um aviso de sucesso e "Desfazer" (a alternância é reversível), no mesmo padrão
// de ApptActions/ThreadActions (spec §135/§141/§146).
export function ClinicalToggle({
  id,
  kind,
  active,
}: {
  id: string;
  kind: "problem" | "medication";
  active: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, start] = useTransition();
  const action = kind === "problem" ? toggleProblem : toggleMedication;

  function run(isUndo: boolean) {
    const fd = new FormData();
    fd.set("id", id);
    start(async () => {
      await action(fd);
      router.refresh();
      if (isUndo) return;
      const msg =
        kind === "problem"
          ? active
            ? "Problema resolvido."
            : "Problema reaberto."
          : active
            ? "Medicação suspensa."
            : "Medicação retomada.";
      toast.toast({ message: msg, kind: "success", action: { label: "Desfazer", onClick: () => run(true) } });
    });
  }

  const text = kind === "problem" ? (active ? "Resolver" : "Reabrir") : active ? "Suspender" : "Retomar";

  return (
    <button
      type="button"
      disabled={isPending}
      aria-busy={isPending || undefined}
      data-pending={isPending ? "" : undefined}
      data-clinical-toggle={kind}
      onClick={() => run(false)}
      title={text}
      aria-label={text}
      className="btn btn-sm btn-ghost"
    >
      {isPending ? <Spinner className="mr-1" /> : null}
      {kind === "problem" && active ? <IconCheck className="h-4 w-4" /> : text}
    </button>
  );
}
