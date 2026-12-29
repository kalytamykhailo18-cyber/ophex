"use client";

import { useState } from "react";

// Campos de faturamento da consulta. "Plano" e "Autorização" só fazem sentido
// quando a cobrança é por convênio: no modo particular o servidor descarta esses
// valores (setAppointmentInsurance zera plan/auth). Sem feedback visual, o usuário
// podia escolher um plano em "Particular", salvar e ver "salvo: particular" sem
// perceber que a escolha foi ignorada. Aqui observamos o tipo de pagamento e
// desabilitamos os campos dependentes quando é particular, deixando a regra clara
// e evitando a perda silenciosa. A validação de verdade continua no servidor.
export default function AppointmentBillingFields({
  defaultPayerType,
  defaultPlanId,
  defaultAuth,
  plans,
}: {
  defaultPayerType: string;
  defaultPlanId: string;
  defaultAuth: string;
  plans: { id: string; label: string }[];
}) {
  const [payer, setPayer] = useState(defaultPayerType === "insurance" ? "insurance" : "private");
  const isInsurance = payer === "insurance";

  return (
    <>
      <label className="block text-xs">Como esta consulta é cobrada
        <select
          name="payerType"
          value={payer}
          onChange={(e) => setPayer(e.target.value)}
          className="select select-sm w-full"
          data-appt-payer
        >
          <option value="private">Particular</option>
          <option value="insurance">Convênio</option>
        </select>
      </label>

      <label className={`block text-xs transition-opacity ${isInsurance ? "" : "opacity-50"}`}>Plano (se convênio)
        <select
          name="insurancePlanId"
          defaultValue={defaultPlanId}
          disabled={!isInsurance}
          className="select select-sm w-full"
          data-appt-plan
        >
          <option value="">Sem plano específico</option>
          {plans.map((pl) => (
            <option key={pl.id} value={pl.id}>{pl.label}</option>
          ))}
        </select>
      </label>

      <label className={`block text-xs transition-opacity ${isInsurance ? "" : "opacity-50"}`}>Autorização (guia/senha)
        <input
          name="authorizationCode"
          defaultValue={defaultAuth}
          disabled={!isInsurance}
          maxLength={60}
          placeholder="Nº de autorização do convênio"
          className="input input-sm w-full"
          data-appt-authorization
        />
      </label>

      {!isInsurance ? (
        <p className="anim-field text-[11px] text-faint" data-appt-billing-hint>
          Plano e autorização valem quando a cobrança é por convênio.
        </p>
      ) : null}
    </>
  );
}
