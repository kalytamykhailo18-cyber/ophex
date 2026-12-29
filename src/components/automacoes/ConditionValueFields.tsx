"use client";

import { useState } from "react";

// Linha de "adicionar condição" do construtor de automações. O campo de valor
// reage ao campo escolhido: quando o campo tem uma lista fixa de valores
// (ex.: Pagamento = Particular/Convênio, Consentimento = Autorizado/Não),
// mostra um select com exatamente esses valores, em vez de texto livre que
// poderia nunca casar por causa de um typo. Campos abertos (etapa, etiqueta,
// origem, serviço) seguem com texto livre.
export default function ConditionValueFields({
  fields,
  ops,
}: {
  fields: { key: string; label: string; values?: string[] }[];
  ops: { key: string; label: string }[];
}) {
  const [field, setField] = useState(fields[0]?.key ?? "");
  const current = fields.find((f) => f.key === field);
  return (
    <>
      <select
        name="field"
        value={field}
        onChange={(e) => setField(e.target.value)}
        className="input input-sm w-44"
        aria-label="Campo"
      >
        {fields.map((f) => (
          <option key={f.key} value={f.key}>{f.label}</option>
        ))}
      </select>
      <select name="op" className="input input-sm w-24" aria-label="Operador">
        {ops.map((o) => (
          <option key={o.key} value={o.key}>{o.label}</option>
        ))}
      </select>
      {current?.values ? (
        <select name="value" required defaultValue="" className="input input-sm w-40" aria-label="Valor">
          <option value="" disabled>escolha</option>
          {current.values.map((v) => (
            <option key={v} value={v}>{v}</option>
          ))}
        </select>
      ) : (
        <input name="value" required placeholder="valor" className="input input-sm w-40" aria-label="Valor" />
      )}
    </>
  );
}
