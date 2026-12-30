"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { recategorizeDocument, deleteDocument } from "@/lib/actions/documents";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";
import { Spinner } from "@/components/ui/SubmitButton";
import { IconX } from "@/components/icons";

// Ações por documento na galeria (§8.3): recategorizar (com estado de salvando +
// aviso) e excluir (confirmação nomeando o arquivo + consequência, §137). Excluir
// é uma retenção lógica (o arquivo fica guardado, fora da vista), não um apagão.
export function RecategorizeControl({
  documentId,
  category,
  options,
}: {
  documentId: string;
  category: string;
  options: string[];
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [value, setValue] = useState(category);

  function save() {
    if (value === category) return;
    const fd = new FormData();
    fd.set("id", documentId);
    fd.set("category", value);
    start(async () => {
      // Ramifica no resultado: uma recusa (documento excluído em paralelo pela
      // retenção LGPD, fora de escopo, sem permissão) mostra o motivo real em
      // vez de um "recategorizado" falso (§2, no false success).
      const res = await recategorizeDocument(fd);
      router.refresh();
      if (res?.ok) {
        toast.success("Documento recategorizado.");
      } else if (res?.info) {
        toast.info(res.info);
      } else {
        toast.error(res?.error ?? "Não foi possível recategorizar o documento.");
        setValue(category); // volta a seleção ao estado real do servidor
      }
    });
  }

  return (
    <div className="flex items-center gap-1">
      <select value={value} onChange={(e) => setValue(e.target.value)} className="select w-auto text-xs" aria-label="Categoria do documento" data-doc-category>
        {options.map((c) => (
          <option key={c} value={c}>{c}</option>
        ))}
      </select>
      <button
        type="button"
        onClick={save}
        disabled={pending || value === category}
        aria-busy={pending || undefined}
        data-pending={pending ? "" : undefined}
        data-doc-recategorize
        className="btn btn-sm btn-ghost"
        title="Recategorizar"
      >
        {pending ? <Spinner /> : "OK"}
      </button>
    </div>
  );
}

export function DeleteDocumentButton({ documentId, fileName }: { documentId: string; fileName: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);

  function confirm() {
    const fd = new FormData();
    fd.set("id", documentId);
    start(async () => {
      await deleteDocument(fd);
      router.refresh();
      setOpen(false);
      toast.success("Documento excluído (retido na conta da clínica).");
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="btn btn-sm btn-danger-ghost"
        title="Excluir (retido)"
        aria-label="Excluir documento"
        aria-haspopup="dialog"
        data-doc-delete
      >
        <IconX className="h-4 w-4" />
      </button>
      <ConfirmDialog
        open={open}
        danger
        pending={pending}
        title="Excluir documento?"
        description={
          <>
            O documento <strong>{fileName}</strong> sai da vista do prontuário. Ele fica retido na conta da clínica (retenção legal), não é apagado de vez, e a exclusão é registrada.
          </>
        }
        confirmLabel="Excluir"
        onConfirm={confirm}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
