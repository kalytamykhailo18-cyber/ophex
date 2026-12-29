"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { createPayment } from "@/lib/actions/payments";
import { IconPlus, IconWallet } from "@/components/icons";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { useToast } from "@/components/ui/Toast";
import { FieldError } from "@/components/ui/FieldError";
import { useInlineValidation, type FieldValidators } from "@/components/ui/useInlineValidation";
import { useRevealFocus } from "@/components/ui/useRevealFocus";

type Opt = { id: string; name: string };

// Validação inline (§136) casando com o servidor (createPayment): paciente
// obrigatório, descrição com ao menos 2 caracteres e um valor que converta
// para centavos positivos — a mesma conta do servidor (replace "," -> ".")
// para nunca recusar o que ele aceitaria nem aceitar o que ele recusaria.
const validators: FieldValidators = {
  patientId: (v) => (v ? null : "Selecione o paciente."),
  description: (v) => (v.trim().length >= 2 ? null : "Descreva a cobrança (mín. 2 caracteres)."),
  amount: (v) => {
    if (!v.trim()) return "Informe o valor.";
    const cents = Math.round(parseFloat(v.replace(",", ".")) * 100);
    return Number.isFinite(cents) && cents > 0 ? null : "Valor inválido (ex.: 350,00).";
  },
};

export default function PaymentForm({ patients }: { patients: Opt[] }) {
  const [state, action] = useActionState(createPayment, undefined);
  const toast = useToast();
  const [open, setOpen] = useState(false);
  // Campos controlados: no React 19 o <form action> reseta ao concluir a ação
  // (requestFormReset), inclusive quando ela retorna {error}. Sem estado próprio,
  // um erro de servidor (ex.: paciente fora do acesso) apagaria tudo o preenchido.
  const [patientId, setPatientId] = useState("");
  const [description, setDescription] = useState("");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("pix");
  const { validateAll, reset: resetValidation, fieldProps, errorFor, formRef } = useInlineValidation(validators);
  const { triggerRef } = useRevealFocus(open, formRef, { onClose: () => setOpen(false) });
  const lastShown = useRef<typeof state>(undefined);

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success("Cobrança gerada.");
      formRef.current?.reset();
      resetValidation();
      setPatientId("");
      setDescription("");
      setAmount("");
      setMethod("pix");
      setOpen(false);
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, toast, formRef, resetValidation]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-primary w-full">
        <IconPlus className="h-4 w-4" /> Nova cobrança
      </button>
    );
  }

  return (
    <form
      ref={formRef}
      action={action}
      noValidate
      onSubmit={(e) => {
        if (!validateAll()) e.preventDefault();
      }}
      className="card card-pad space-y-3 anim-pop origin-top"
    >
      <div className="flex items-center gap-2">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-50 text-brand"><IconWallet className="h-4 w-4" /></span>
        <h2 className="text-sm font-semibold text-ink">Nova cobrança</h2>
      </div>

      <div>
        <label className="label">Paciente</label>
        <select name="patientId" required className="select" {...fieldProps("patientId")} value={patientId} onChange={(e) => { setPatientId(e.target.value); fieldProps("patientId").onChange?.(e); }}>
          <option value="" disabled>Selecione o paciente</option>
          {patients.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <FieldError id="patientId-error" message={errorFor("patientId")} />
      </div>

      <div>
        <label className="label">Descrição</label>
        <input name="description" required placeholder="Ex.: Consulta" className="input" {...fieldProps("description")} value={description} onChange={(e) => { setDescription(e.target.value); fieldProps("description").onChange?.(e); }} />
        <FieldError id="description-error" message={errorFor("description")} />
      </div>

      <div className="flex gap-2">
        <div className="w-1/2">
          <label className="label">Valor (R$)</label>
          <input name="amount" required inputMode="decimal" placeholder="350,00" className="input" {...fieldProps("amount")} value={amount} onChange={(e) => { setAmount(e.target.value); fieldProps("amount").onChange?.(e); }} />
          <FieldError id="amount-error" message={errorFor("amount")} />
        </div>
        <div className="w-1/2">
          <label className="label">Método</label>
          <select name="method" value={method} onChange={(e) => setMethod(e.target.value)} className="select">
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

      <div className="flex gap-2">
        <SubmitButton className="btn btn-primary flex-1" pendingLabel="Gerando...">
          Gerar cobrança
        </SubmitButton>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-outline">Cancelar</button>
      </div>
    </form>
  );
}
