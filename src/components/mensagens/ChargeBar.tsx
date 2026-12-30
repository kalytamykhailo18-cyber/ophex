"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { operatorSendCharge, operatorConfirmCharge } from "@/lib/actions/conversations";
import { useToast } from "@/components/ui/Toast";
import { Spinner } from "@/components/ui/SubmitButton";
import { brl } from "@/lib/format";

// Barra de cobrança dentro da conversa (Fase 8 §4): gerar o link de pagamento e
// confirmar o pagamento sem sair do thread. Antes eram forms sem retorno nenhum;
// agora mostram estado de carregando (sem clique duplo) e um aviso de sucesso
// (spec §141). Mantém o fluxo clique→ação das suítes de gate — nenhum diálogo
// bloqueante entra aqui — e todos os data-* (data-charge-bar/service/amount/
// send-charge/confirm-charge) seguem iguais.
export default function ChargeBar({
  conversationId,
  services,
  openCharge,
}: {
  conversationId: string;
  services: { id: string; name: string }[];
  openCharge: { id: string; amountCents: number } | null;
}) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const [running, setRunning] = useState<string | null>(null);

  function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setRunning("send");
    startTransition(async () => {
      try {
        const r = await operatorSendCharge(fd);
        router.refresh();
        if (!r.ok) {
          toast.error(r.reason === "no_patient"
            ? "Esta conversa não está vinculada a um paciente para cobrar."
            : "Escolha um serviço ou informe um valor em centavos.");
        } else if (!r.sent) {
          toast.info("Cobrança criada, mas a mensagem não saiu (sem canal de WhatsApp nesta conversa). Envie o link por outra via.");
        } else {
          toast.success("Cobrança enviada na conversa.");
        }
      } catch {
        toast.error("Não foi possível enviar a cobrança. Tente novamente.");
      } finally {
        setRunning(null);
      }
    });
  }

  function confirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setRunning("confirm");
    startTransition(async () => {
      try {
        const r = await operatorConfirmCharge(fd);
        router.refresh();
        if (r.ok) {
          if (r.appointmentOutcome === "released") {
            toast.info("Pagamento confirmado, mas a reserva do horário já havia sido liberada. Reagende o paciente ou estorne.");
          } else {
            toast.success("Pagamento confirmado.");
          }
        } else if (r.reason === "not_open") {
          toast.info("Esta cobrança já não estava aberta — pode já ter sido confirmada ou cancelada.");
        } else if (r.reason === "race") {
          toast.info("A cobrança foi atualizada em paralelo. Confira o status na conversa.");
        } else {
          toast.error("Cobrança não encontrada.");
        }
      } catch {
        toast.error("Não foi possível confirmar o pagamento. Tente novamente.");
      } finally {
        setRunning(null);
      }
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-2 px-3 py-2 text-xs lg:px-5" data-charge-bar>
      <span className="font-medium text-faint">Cobrança</span>
      <form onSubmit={send} className="flex items-center gap-1" data-send-charge-form>
        <input type="hidden" name="conversationId" value={conversationId} />
        <select name="serviceId" defaultValue="" className="select select-xs max-w-[11rem]" aria-label="Serviço da cobrança" data-charge-service>
          <option value="">Valor avulso (centavos)…</option>
          {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        <input name="amountCents" inputMode="numeric" placeholder="ex.: 35000" className="w-24 rounded-lg border border-line-strong bg-surface px-2 py-1 text-xs outline-none focus:border-brand" aria-label="Valor avulso em centavos" data-charge-amount />
        <button
          type="submit"
          className="btn btn-xs btn-outline"
          data-send-charge
          disabled={isPending}
          aria-busy={running === "send" || undefined}
          data-pending={running === "send" ? "" : undefined}
        >
          {running === "send" ? <Spinner className="mr-1" /> : null}
          Gerar cobrança
        </button>
      </form>
      {openCharge ? (
        <form onSubmit={confirm} data-confirm-charge-form>
          <input type="hidden" name="id" value={openCharge.id} />
          <input type="hidden" name="reason" value="Confirmação de pagamento pela equipe (inbox)" />
          <button
            type="submit"
            className="btn btn-xs btn-outline"
            data-confirm-charge
            disabled={isPending}
            aria-busy={running === "confirm" || undefined}
            data-pending={running === "confirm" ? "" : undefined}
          >
            {running === "confirm" ? <Spinner className="mr-1" /> : null}
            Confirmar pagamento ({brl(openCharge.amountCents)})
          </button>
        </form>
      ) : null}
    </div>
  );
}
