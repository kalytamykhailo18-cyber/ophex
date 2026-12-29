"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { PasswordInput } from "@/components/ui/PasswordInput";

// Formulário de conexão de número com o modo reativo: ao escolher "Número real
// (live)" as credenciais da Meta aparecem já marcadas como obrigatórias, em vez
// de ficarem escondidas num <details> recolhido e só o usuário descobrir que
// faltam depois de um envio recusado. O servidor (connectChannel) exige
// phoneNumberId + token no modo live de forma autoritativa; aqui o required do
// navegador e a revelação automática espelham essa regra (guarda cliente+servidor).
export default function WhatsAppConnectForm({
  action,
  clinics,
}: {
  action: (formData: FormData) => void | Promise<void>;
  clinics: { id: string; name: string }[];
}) {
  const [mode, setMode] = useState<"sandbox" | "live">("sandbox");
  const live = mode === "live";

  return (
    <form action={action} className="card mt-5 space-y-3 p-5" data-connect-form>
      <h2 className="text-sm font-semibold text-ink">Conectar um número</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Rótulo
          <input name="label" required maxLength={60} placeholder="Ex.: Unidade Centro" className="input input-sm mt-1 w-full" />
        </label>
        <label className="text-sm">Modo
          <select
            name="mode"
            value={mode}
            onChange={(e) => setMode(e.target.value === "live" ? "live" : "sandbox")}
            data-mode
            className="input input-sm mt-1 w-full"
          >
            <option value="sandbox">Sandbox (teste no sistema)</option>
            <option value="live">Número real (Meta Cloud API)</option>
          </select>
        </label>
        {clinics.length > 1 ? (
          <label className="text-sm">Clínica (opcional)
            <select name="clinicId" className="input input-sm mt-1 w-full">
              <option value="">Todas as clínicas</option>
              {clinics.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        ) : null}
        <label className="text-sm">Telefone de exibição
          <input name="displayPhone" maxLength={40} placeholder="+55 62 9...." className="input input-sm mt-1 w-full" />
        </label>
      </div>

      {live ? (
        <div className="anim-field rounded-lg border border-warn/30 bg-warn-50 p-3 text-xs" data-live-credentials>
          <p className="mb-2 font-medium text-warn">Credenciais do número real (Meta Cloud API) — obrigatórias para conectar um número live.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            <label>phone_number_id<input name="phoneNumberId" required className="input input-sm mt-1 w-full" /></label>
            <label>WABA ID<input name="wabaId" className="input input-sm mt-1 w-full" /></label>
            <label>Token permanente<PasswordInput name="token" autoComplete="off" required className="input input-sm w-full" wrapperClassName="mt-1 w-full" /></label>
          </div>
          <p className="mt-2 text-faint">A Meta precisa aprovar o número e a conta comercial antes de ele enviar mensagens.</p>
        </div>
      ) : (
        <p className="anim-field rounded-lg bg-surface-2 p-3 text-xs text-faint" data-sandbox-note>
          No modo sandbox você testa todo o fluxo dentro do sistema, sem credenciais da Meta nem aprovação. Troque para &quot;Número real&quot; quando for conectar um número já aprovado.
        </p>
      )}

      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Conectando...">Conectar número</SubmitButton>
    </form>
  );
}
