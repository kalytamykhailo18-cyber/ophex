"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { PasswordInput } from "@/components/ui/PasswordInput";

// Formulário de conexão do Asaas com o ambiente reativo: o servidor
// (connectAsaas) só exige a chave de API no modo "produção (live)"; aqui o
// required do navegador acompanha o seletor de ambiente, para o modo live não
// deixar enviar sem chave (evita o erro nokey num ida-e-volta) e o sandbox
// deixar claro que a chave é opcional. Guarda cliente que espelha a do servidor.
export default function AsaasConnectForm({
  action,
  connected,
  defaultMode,
}: {
  action: (formData: FormData) => void | Promise<void>;
  connected: boolean;
  defaultMode: "sandbox" | "live";
}) {
  const [mode, setMode] = useState<"sandbox" | "live">(defaultMode);
  const live = mode === "live";

  return (
    <form action={action} className="card mt-5 space-y-3 p-5" data-asaas-connect-form>
      <h2 className="text-sm font-semibold text-ink">{connected ? "Reconectar" : "Conectar a conta Asaas"}</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs text-muted">
          Ambiente
          <select
            name="mode"
            value={mode}
            onChange={(e) => setMode(e.target.value === "live" ? "live" : "sandbox")}
            data-asaas-mode-select
            className="input input-sm mt-1 w-full"
          >
            <option value="sandbox">Sandbox (teste no sistema)</option>
            <option value="live">Produção (API real do Asaas)</option>
          </select>
        </label>
        <label className="block text-xs text-muted">
          Chave de API do Asaas {live ? <span className="text-danger">*</span> : <span className="text-faint">(opcional no sandbox)</span>}
          <PasswordInput
            name="credential"
            autoComplete="off"
            required={live}
            placeholder={live ? "obrigatória no modo produção" : "opcional no sandbox"}
            className="input input-sm w-full"
            wrapperClassName="mt-1 w-full"
            data-asaas-credential
          />
        </label>
      </div>
      <p className="anim-field text-[11px] text-faint" data-asaas-mode-note>
        {live
          ? "No modo produção o sistema chama a API real do Asaas, então a chave de API é obrigatória."
          : "No sandbox você testa cobranças, links e confirmação de pagamento sem uma conta real nem chave."}
      </p>
      <p className="text-[11px] text-faint">A chave fica guardada de forma segura (somente os 4 últimos caracteres aparecem).</p>
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel={connected ? "Salvando..." : "Conectando..."} data-asaas-connect>{connected ? "Salvar" : "Conectar"}</SubmitButton>
    </form>
  );
}
