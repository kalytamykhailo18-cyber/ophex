"use client";

import { useState } from "react";
import { checkTemplateVars } from "@/lib/whatsapp/template-vars";

// Campo do corpo do modelo com prévia ao vivo das variáveis {{n}}. Mostra, antes
// de enviar para a Meta, se a numeração está válida — a mesma checagem roda no
// servidor de forma autoritativa, mas aqui o usuário já vê o problema digitando.
export default function TemplateBodyField() {
  const [body, setBody] = useState("");
  const trimmed = body.trim();
  const check = checkTemplateVars(body);

  return (
    <div>
      <label className="block text-sm">Corpo da mensagem
        <textarea
          name="bodyText"
          required
          rows={3}
          maxLength={1024}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Olá {{1}}, lembrando da sua consulta em {{2}}. Responda SIM para confirmar."
          className="input mt-1 w-full"
          aria-invalid={trimmed !== "" && !check.ok ? true : undefined}
          data-body-field
        />
      </label>
      {trimmed === "" ? null : check.ok ? (
        <p className="anim-field mt-1 text-[11px] text-faint" data-vars-ok>
          {check.vars.length === 0
            ? "Sem variáveis. A mensagem será enviada exatamente como escrita."
            : `${check.vars.length} ${check.vars.length === 1 ? "variável" : "variáveis"}: ${check.vars.map((v) => `{{${v}}}`).join(", ")} — preenchidas no envio (nome, data etc.).`}
        </p>
      ) : (
        <p className="anim-field mt-1 rounded bg-amber-50 px-2 py-1 text-[11px] text-amber-800" data-vars-warn>
          {check.message}
        </p>
      )}
    </div>
  );
}
