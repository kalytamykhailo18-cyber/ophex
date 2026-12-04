"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createPayment } from "@/lib/actions/payments";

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
      <button
        onClick={() => setOpen(true)}
        className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800"
      >
        Nova cobrança
      </button>
    );
  }

  return (
    <form ref={ref} action={action} className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-slate-800">Nova cobrança</h2>
      <select name="patientId" required defaultValue="" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
        <option value="" disabled>Paciente</option>
        {patients.map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </select>
      <input name="description" required placeholder="Descrição (ex.: Consulta)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
      <div className="flex gap-2">
        <input name="amount" required inputMode="decimal" placeholder="Valor (R$)" className="w-1/2 rounded-lg border border-slate-300 px-3 py-2 text-sm" />
        <select name="method" defaultValue="pix" className="w-1/2 rounded-lg border border-slate-300 px-3 py-2 text-sm">
          <option value="pix">PIX</option>
          <option value="card">Cartão</option>
          <option value="boleto">Boleto</option>
        </select>
      </div>
      {state?.error ? <p className="text-sm text-red-600">{state.error}</p> : null}
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60">
          {pending ? "Gerando..." : "Gerar cobrança"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100">
          Cancelar
        </button>
      </div>
    </form>
  );
}
