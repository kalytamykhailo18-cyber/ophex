"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelSessionPackage } from "@/lib/actions/session-packages";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

// Cancelar um pacote de sessões é destrutivo e fica registrado: antes disparava
// no clique de um botão simples. Agora confirma nomeando o pacote + a consequência
// e dá aviso de sucesso, atualizando a página no lugar (§137/§141).
export default function CancelPackageButton({
  patientId,
  packageId,
  name,
  remaining,
}: {
  patientId: string;
  packageId: string;
  name: string;
  remaining: number;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  function confirm() {
    const fd = new FormData();
    fd.set("patientId", patientId);
    fd.set("packageId", packageId);
    start(async () => {
      await cancelSessionPackage(fd);
      router.refresh();
      setOpen(false);
      toast.success("Pacote cancelado.");
    });
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className="btn btn-sm btn-danger-ghost" data-package-cancel>
        Cancelar
      </button>
      <ConfirmDialog
        open={open}
        danger
        pending={pending}
        title="Cancelar este pacote?"
        description={
          <>
            &ldquo;{name}&rdquo; passa a <strong>Cancelado</strong>
            {remaining > 0 ? <> e as {remaining} sessões restantes deixam de valer</> : null}. As sessões já registradas continuam no histórico e a ação fica registrada.
          </>
        }
        confirmLabel="Cancelar pacote"
        cancelLabel="Voltar"
        onConfirm={confirm}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      />
    </>
  );
}
