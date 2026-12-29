"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cancelPrescription } from "@/lib/actions/prescriptions";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toast";

// Cancelar uma receita é destrutivo e legalmente relevante: antes disparava no
// clique com só o motivo obrigatório. Agora confirma nomeando a consequência
// (vira Cancelada, sem reativar — só reemitir) e dá aviso de sucesso (§137/§141).
export default function CancelPrescriptionButton({ prescriptionId }: { prescriptionId: string }) {
  const router = useRouter();
  const toast = useToast();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState(false);

  function openConfirm() {
    if (!reason.trim()) {
      setErr(true);
      return;
    }
    setErr(false);
    setOpen(true);
  }

  function confirm() {
    const fd = new FormData();
    fd.set("id", prescriptionId);
    fd.set("reason", reason.trim());
    start(async () => {
      await cancelPrescription(fd);
      router.refresh();
      setOpen(false);
      toast.success("Receita cancelada.");
    });
  }

  return (
    <div className="card card-pad flex items-end gap-2">
      <div className="flex-1">
        <label className="label" htmlFor="rx-cancel-reason">Cancelar receita</label>
        <input
          id="rx-cancel-reason"
          value={reason}
          onChange={(e) => {
            setReason(e.target.value);
            if (e.target.value.trim()) setErr(false);
          }}
          placeholder="Motivo (obrigatório)"
          className={`input ${err ? "border-danger" : ""}`}
          data-rx-cancel-reason
          aria-invalid={err || undefined}
        />
        {err ? <p className="anim-field mt-0.5 text-[11px] text-danger">Informe o motivo para cancelar.</p> : null}
      </div>
      <button type="button" onClick={openConfirm} aria-haspopup="dialog" className="btn btn-sm btn-danger-ghost" data-rx-cancel>Cancelar</button>
      <ConfirmDialog
        open={open}
        danger
        pending={pending}
        title="Cancelar esta receita?"
        description={
          <>
            A receita passa a <strong>Cancelada</strong> e não pode ser reativada — para uma nova, use &ldquo;Reemitir&rdquo;. A ação fica registrada com o motivo informado.
          </>
        }
        confirmLabel="Cancelar receita"
        cancelLabel="Voltar"
        onConfirm={confirm}
        onClose={() => {
          if (!pending) setOpen(false);
        }}
      />
    </div>
  );
}
