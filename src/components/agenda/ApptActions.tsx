"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ApptStatus } from "@/db/schema";
import { setAppointmentStatus, cancelAppointment, setCheckIn } from "@/lib/actions/appointments";
import { useToast } from "@/components/ui/Toast";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { Spinner } from "@/components/ui/SubmitButton";
import { IconCheck } from "@/components/icons";

export type Act = { status: ApptStatus; label: string; danger?: boolean; icon?: boolean };

// Mensagem de sucesso por transição (spec §141: o sucesso é sempre confirmado).
const STATUS_MSG: Record<ApptStatus, string> = {
  scheduled: "Consulta reaberta.",
  pending_payment: "Consulta atualizada.",
  confirmed: "Consulta confirmada.",
  done: "Consulta concluída.",
  canceled: "Consulta cancelada.",
  no_show: "Marcada como falta.",
};

// Retorno honesto quando a ação NÃO se aplicou (antes tudo virava "sucesso", mesmo
// numa transição inválida ou numa corrida perdida). Regra RBAC+UX: todo caso visível.
type FailReason = "invalid" | "forbidden" | "stale" | "notfound" | "slot_taken";
const FAIL_MSG: Record<FailReason, string> = {
  forbidden: "Só a gestão pode confirmar uma consulta antes do pagamento.",
  stale: "A consulta mudou de situação em outro lugar. Atualizamos a tela.",
  notfound: "Consulta não encontrada. Atualizamos a tela.",
  invalid: "Essa mudança não é possível na situação atual da consulta.",
  slot_taken: "Este horário já foi ocupado por outra consulta. Reabra em um novo horário.",
};

// Ações de uma consulta na agenda e no detalhe: mudança de situação, cancelar
// (com confirmação + motivo, auditado) e registrar chegada. Dá retorno por
// aviso (toast) e oferece "Desfazer" nas mudanças reversíveis (falta/cancelar),
// que é a rede de segurança que a recepção precisa para um toque errado.
export default function ApptActions({
  id,
  patientName,
  timeLabel,
  acts,
  canCheckIn,
  size = "sm",
}: {
  id: string;
  patientName: string;
  timeLabel: string;
  acts: Act[];
  canCheckIn: boolean;
  size?: "sm" | "xs";
}) {
  const router = useRouter();
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const [running, setRunning] = useState<string | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [canceling, setCanceling] = useState(false);
  const btn = `btn btn-${size}`;

  // Avisa o motivo de a ação não ter se aplicado: corrida perdida é benigna (info,
  // já atualizamos a tela); falta de permissão / inválido é erro.
  function notifyFail(reason: FailReason) {
    if (reason === "stale") toast.info(FAIL_MSG[reason]);
    else toast.error(FAIL_MSG[reason]);
  }

  // Reverte para "agendada" (desfazer de falta/cancelamento). canceled->scheduled
  // e no_show->scheduled são transições válidas.
  function undoToScheduled() {
    const fd = new FormData();
    fd.set("id", id);
    fd.set("status", "scheduled");
    startTransition(async () => {
      try {
        const res = await setAppointmentStatus(fd);
        router.refresh();
        if (res.ok) toast.success("Consulta reaberta.");
        else notifyFail(res.reason);
      } catch {
        toast.error("Não foi possível reabrir a consulta. Tente novamente.");
      }
    });
  }

  function changeStatus(status: ApptStatus) {
    setRunning(status);
    const fd = new FormData();
    fd.set("id", id);
    fd.set("status", status);
    startTransition(async () => {
      try {
        const res = await setAppointmentStatus(fd);
        router.refresh();
        if (res.ok) {
          toast.toast({
            message: STATUS_MSG[status],
            kind: "success",
            action: status === "no_show" ? { label: "Desfazer", onClick: undoToScheduled } : undefined,
          });
        } else {
          notifyFail(res.reason);
        }
      } catch {
        toast.error("Não foi possível atualizar a consulta. Tente novamente.");
      } finally {
        setRunning(null);
      }
    });
  }

  function checkIn() {
    setRunning("checkin");
    const fd = new FormData();
    fd.set("id", id);
    startTransition(async () => {
      try {
        const res = await setCheckIn(fd);
        router.refresh();
        if (res.ok) toast.success("Chegada registrada.");
        else notifyFail(res.reason);
      } catch {
        toast.error("Não foi possível registrar a chegada. Tente novamente.");
      } finally {
        setRunning(null);
      }
    });
  }

  function confirmCancel() {
    setCanceling(true);
    const fd = new FormData();
    fd.set("id", id);
    fd.set("reason", reason);
    startTransition(async () => {
      try {
        const res = await cancelAppointment(fd);
        router.refresh();
        setCancelOpen(false);
        setReason("");
        if (res.ok) toast.toast({ message: "Consulta cancelada.", kind: "success", action: { label: "Desfazer", onClick: undoToScheduled } });
        else notifyFail(res.reason);
      } catch {
        toast.error("Não foi possível cancelar a consulta. Tente novamente.");
      } finally {
        setCanceling(false);
      }
    });
  }

  return (
    <>
      {canCheckIn ? (
        <ActionButton onRun={checkIn} className={`${btn} btn-outline`} busy={running === "checkin"} disabled={isPending}>
          <IconCheck className="h-4 w-4" /> Registrar chegada
        </ActionButton>
      ) : null}

      {acts.map((act) =>
        act.status === "canceled" ? (
          <button
            key="canceled"
            type="button"
            onClick={() => setCancelOpen(true)}
            disabled={isPending}
            aria-haspopup="dialog"
            className={`${btn} btn-danger-ghost`}
          >
            {act.label}
          </button>
        ) : (
          <ActionButton
            key={act.status}
            onRun={() => changeStatus(act.status)}
            className={`${btn} ${act.danger ? "btn-danger-ghost" : "btn-outline"}`}
            busy={running === act.status}
            disabled={isPending}
          >
            {act.icon ? <IconCheck className="h-4 w-4" /> : null}
            {act.label}
          </ActionButton>
        ),
      )}

      <ConfirmDialog
        open={cancelOpen}
        title="Cancelar consulta"
        description={<>Cancelar a consulta de <strong className="text-ink">{patientName}</strong> em {timeLabel}. O horário fica livre para outro paciente. Você pode desfazer logo em seguida.</>}
        confirmLabel="Cancelar consulta"
        cancelLabel="Voltar"
        danger
        pending={canceling}
        onConfirm={confirmCancel}
        onClose={() => {
          if (!canceling) {
            setCancelOpen(false);
            setReason("");
          }
        }}
      >
        <label htmlFor={`cancel-reason-${id}`} className="label">Motivo (opcional)</label>
        <input
          id={`cancel-reason-${id}`}
          name="reason"
          type="text"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="Ex.: paciente pediu para remarcar"
          className="input"
        />
      </ConfirmDialog>
    </>
  );
}

// Botão que dispara uma ação imperativa mantendo o contrato de "enviando"
// (desabilita + aria-busy + data-pending + spinner). Fica dentro de um <form>
// só para manter o agrupamento semântico; o envio nativo é interceptado.
function ActionButton({
  onRun,
  className,
  busy,
  disabled,
  children,
}: {
  onRun: () => void;
  className: string;
  busy: boolean;
  disabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onRun();
      }}
    >
      <button
        type="submit"
        className={className}
        disabled={disabled}
        aria-busy={busy || undefined}
        data-pending={busy ? "" : undefined}
      >
        {busy ? <Spinner className="mr-2" /> : null}
        {children}
      </button>
    </form>
  );
}
