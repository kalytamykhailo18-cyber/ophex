"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelClinicalDocument } from "@/lib/actions/clinical-documents";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

// Cancelar um documento clínico (atestado, declaração, laudo) é destrutivo e fica
// registrado: antes disparava direto no clique de um botão fantasma. Agora confirma
// nomeando a consequência e dá aviso de sucesso, atualizando a página no lugar
// para o documento aparecer já como "Cancelado" (§137/§141).
export default function CancelDocumentButton({ documentId, title }: { documentId: string; title: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  function confirm() {
    const fd = new FormData();
    fd.set("id", documentId);
    start(async () => {
      await cancelClinicalDocument(fd);
      router.refresh();
      setOpen(false);
      toast.success("Documento cancelado.");
    });
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-haspopup="dialog" className="btn btn-sm btn-danger-ghost" data-doc-cancel>
        Cancelar
      </button>
      <ConfirmDialog
        open={open}
        danger
        pending={pending}
        title="Cancelar este documento?"
        description={
          <>
            &ldquo;{title}&rdquo; passa a <strong>Cancelado</strong> e deixa de valer. O documento continua no histórico e a ação fica registrada. Para um novo, emita outro.
          </>
        }
        confirmLabel="Cancelar documento"
        cancelLabel="Voltar"
        onConfirm={confirm}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      />
    </>
  );
}
