"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { revertSessionUse } from "@/lib/actions/session-packages";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

// Desfazer uma sessão registrada por engano. Sessão pré-paga é dinheiro do
// cliente, então a ação confirma a consequência (devolve o saldo) e avisa no
// sucesso, atualizando a página no lugar (§137/§141). O mesmo padrão animado do
// cancelamento de pacote.
export default function RevertSessionUseButton({
  patientId,
  useId,
  label,
}: {
  patientId: string;
  useId: string;
  label: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  function confirm() {
    const fd = new FormData();
    fd.set("patientId", patientId);
    fd.set("useId", useId);
    start(async () => {
      const res = await revertSessionUse(fd);
      router.refresh();
      setOpen(false);
      // Sessão pré-paga = dinheiro do cliente: só avisa "saldo devolvido" quando
      // o saldo foi de fato devolvido. Numa recusa (fora do acesso, uso que já
      // não existe, duplo-clique perdido) mostra o motivo real, sem sucesso falso.
      if (res?.ok) toast.success("Sessão desfeita. Saldo devolvido ao pacote.");
      else toast.error(res?.error ?? "Não foi possível desfazer a sessão.");
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-label={`Desfazer ${label}`}
        className="btn btn-xs btn-danger-ghost"
        data-package-use-revert
      >
        Desfazer
      </button>
      <ConfirmDialog
        open={open}
        danger
        pending={pending}
        title="Desfazer esta sessão?"
        description={
          <>
            A sessão <strong>{label}</strong> sai do histórico e <strong>1 sessão volta ao saldo</strong> do pacote. Use quando foi registrada por engano.
          </>
        }
        confirmLabel="Desfazer sessão"
        cancelLabel="Voltar"
        onConfirm={confirm}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      />
    </>
  );
}
