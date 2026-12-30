"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { resolveDispute } from "@/lib/actions/payments";
import { useToast } from "@/components/ui/Toast";
import { Spinner } from "@/components/ui/SubmitButton";

// Resolver uma disputa como GANHA (a clínica manteve o valor). Não é destrutivo,
// então não pede confirmação — mas é dinheiro, então mostra o desfecho REAL: só
// avisa "ganha" quando a transição de fato aconteceu; numa corrida perdida (a
// disputa já saiu de "in_dispute") mostra o motivo, sem falso sucesso (§52). O
// motivo digitado é preservado numa recusa para retry (§50). O caminho "perdida"
// usa ConfirmReasonButton (confirmação + motivo obrigatório).
export default function DisputeWonForm({ id }: { id: string }) {
  const router = useRouter();
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [pending, start] = useTransition();

  function submit() {
    start(async () => {
      const fd = new FormData();
      fd.set("id", id);
      fd.set("outcome", "won");
      fd.set("reason", reason.trim());
      const res = await resolveDispute(fd);
      router.refresh();
      if (res && res.ok === false) {
        toast.error(res.error);
        return;
      }
      setReason("");
      toast.success("Disputa registrada como ganha. Valor mantido.");
    });
  }

  return (
    <div className="space-y-2">
      <label htmlFor="dispute-won-reason" className="label">Disputa ganha (valor mantido)</label>
      <input
        id="dispute-won-reason"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        type="text"
        placeholder="Observação do provedor (opcional)"
        className="input"
        disabled={pending}
      />
      <button
        type="button"
        onClick={submit}
        disabled={pending}
        aria-busy={pending || undefined}
        data-pending={pending ? "" : undefined}
        className="btn btn-sm btn-primary w-full"
        data-dispute-won
      >
        {pending && <Spinner className="mr-2" />}
        {pending ? "Reconciliando..." : "Marcar como ganha"}
      </button>
    </div>
  );
}
