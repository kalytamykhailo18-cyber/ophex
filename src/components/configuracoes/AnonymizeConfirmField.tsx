"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { ANONYMIZE_CONFIRM_WORD } from "@/lib/lgpd";

// A anonimização é a ação irreversível mais grave do produto. O servidor já
// exige a palavra de confirmação, mas um clique com a palavra errada só volta
// via redirect + recarregar. Aqui travamos o botão até a palavra bater (mesma
// normalização do servidor: trim + maiúsculas), reforçando a gravidade e
// evitando o envio inútil. A validação de verdade continua no servidor.
export default function AnonymizeConfirmField() {
  const [value, setValue] = useState("");
  const matches = value.trim().toUpperCase() === ANONYMIZE_CONFIRM_WORD;
  const mismatch = value.trim().length > 0 && !matches;

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      <input
        name="confirm"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={ANONYMIZE_CONFIRM_WORD}
        className="input input-sm w-40"
        aria-label="Confirmação"
        aria-invalid={mismatch || undefined}
        autoComplete="off"
        data-anon-confirm
      />
      <SubmitButton
        className="btn btn-sm btn-danger-ghost"
        pendingLabel="Anonimizando..."
        disabled={!matches}
        data-anon-submit
      >
        Anonimizar titular
      </SubmitButton>
      {mismatch ? (
        <span className="text-xs text-danger" data-anon-mismatch>
          Digite {ANONYMIZE_CONFIRM_WORD} exatamente para liberar.
        </span>
      ) : null}
    </div>
  );
}
