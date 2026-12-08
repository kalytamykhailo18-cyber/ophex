"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createPayment } from "@/lib/actions/payments";
import { IconPlus, IconWallet } from "@/components/icons";

type Opt = { id: string; name: string };

export default function PaymentForm({ patients }: { patients: Opt[] }) {
  const [state, action, pending] = useActionState(createPayment, undefined);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) {
      ref.current?.reset();
      setOpen(false);
    }
  }, [state]);

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="btn btn-primary w-full">
        <IconPlus className="h-4 w-4" /> Nova cobrança
      </button>
    );
  }

  return (
    <form ref={ref} action={action} className="card card-pad space-y-3">
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconWallet className="h-4 w-4" /></span>
        <h2 className="text-sm font-semibold text-ink">Nova cobrança</h2>
      </div>

      <div>
        <label className="label">Paciente</label>
        <select name="patientId" required defaultValue="" className="select">
          <option value="" disabled>Selecione o paciente</option>
          {patients.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </div>

      <div>
        <label className="label">Descrição</label>
        <input name="description" required placeholder="Ex.: Consulta" className="input" />
      </div>

      <div className="flex gap-2">
        <div className="w-1/2">
          <label className="label">Valor (R$)</label>
          <input name="amount" required inputMode="decimal" placeholder="350,00" className="input" />
        </div>
        <div className="w-1/2">
          <label className="label">Método</label>
          <select name="method" defaultValue="pix" className="select">
            <option value="pix">PIX</option>
            <option value="card">Cartão</option>
            <option value="boleto">Boleto</option>
          </select>
        </div>
      </div>

      <div>
        <label className="label">Vencimento <span className="font-normal text-faint">(opcional)</span></label>
        <input name="dueDate" type="date" className="input" />
      </div>

      {state?.error ? <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}

      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="btn btn-primary flex-1">
          {pending ? "Gerando..." : "Gerar cobrança"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
