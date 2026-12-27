"use client";

import { useRef, useState } from "react";
import { setAsaasMode } from "@/lib/actions/asaas";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

// Troca de ambiente do Asaas. Voltar para sandbox é seguro e vai direto; MUDAR
// PARA PRODUÇÃO (live) passa a gerar cobranças REAIS com dinheiro dos pacientes,
// então pede confirmação (§137) antes de enviar. Mantém a estrutura do formulário
// (select name="mode" + data-asaas-mode-form) para não quebrar seletores.
export default function AsaasModeForm({ currentMode }: { currentMode: "sandbox" | "live" }) {
  const formRef = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [mode, setMode] = useState<"sandbox" | "live">(currentMode);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (confirmed.current) {
      confirmed.current = false; // já confirmado: deixa enviar
      return;
    }
    // Só a direção perigosa (entrar em produção) exige confirmação.
    if (mode === "live" && currentMode !== "live") {
      e.preventDefault();
      setConfirmOpen(true);
    }
  }

  return (
    <form
      ref={formRef}
      action={setAsaasMode}
      onSubmit={onSubmit}
      className="mt-3 flex flex-wrap items-center gap-2 border-t border-black/5 pt-3"
      data-asaas-mode-form
    >
      <label className="text-xs text-muted">Ambiente</label>
      <select
        name="mode"
        value={mode}
        onChange={(e) => setMode(e.target.value === "live" ? "live" : "sandbox")}
        className="input input-sm w-auto"
      >
        <option value="sandbox">Sandbox (teste no sistema)</option>
        <option value="live">Produção (API real do Asaas)</option>
      </select>
      <SubmitButton className="btn btn-sm btn-outline" pendingLabel="Aplicando...">Aplicar</SubmitButton>

      <ConfirmDialog
        open={confirmOpen}
        danger
        pending={submitting}
        title="Mudar para produção (live)?"
        description={
          <>
            A partir de agora o sistema gera cobranças <strong>reais</strong> no Asaas (Pix, boleto e cartão), com
            dinheiro de verdade dos pacientes, e confirma pagamentos pela conta real da clínica. Exige a chave de API de
            produção já conectada. Teste em sandbox antes. Você pode voltar para sandbox depois.
          </>
        }
        confirmLabel="Mudar para produção"
        cancelLabel="Cancelar"
        onConfirm={() => {
          confirmed.current = true;
          setSubmitting(true);
          formRef.current?.requestSubmit();
        }}
        onClose={() => {
          if (!submitting) setConfirmOpen(false);
        }}
      />
    </form>
  );
}
