"use client";

import { useState } from "react";
import { FIELD_TYPES } from "@/lib/custom-fields";
import { FieldHint } from "@/components/ui/FieldHint";
import type { CustomField } from "@/db/schema";

// Campos do formulário de campo personalizado (criar e editar). O textarea de
// opções só faz sentido para o tipo "Lista": antes ele aparecia para todos os
// tipos (confundindo, e o servidor descarta opções de tipos que não são lista) e
// nada sinalizava que a lista exige ao menos uma opção até o envio falhar. Agora
// o campo de opções só aparece no tipo Lista, marcado como obrigatório (o
// servidor revalida). O valor digitado é preservado em estado ao alternar o tipo.
export default function CustomFieldInputs({ f }: { f?: CustomField }) {
  const [type, setType] = useState<string>(f?.type ?? "text");
  const [options, setOptions] = useState<string>((f?.options ?? []).join("\n"));
  const isSelect = type === "select";

  return (
    <>
      <label className="block text-sm">
        <span className="mb-1 block text-xs font-medium text-muted">Nome do campo</span>
        <input name="label" required maxLength={80} defaultValue={f?.label ?? ""} placeholder="Ex.: Convênio, Indicação" className="input input-sm w-full" />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-xs font-medium text-muted">Tipo</span>
        <select name="type" value={type} onChange={(e) => setType(e.target.value)} className="input input-sm w-full" data-field-type>
          {FIELD_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </label>
      {isSelect ? (
        <label className="anim-field block text-sm" data-field-options>
          <span className="mb-1 block text-xs font-medium text-muted">Opções da lista <span className="text-danger">*</span> <span className="text-faint">(uma por linha)</span></span>
          <textarea name="options" required rows={2} value={options} onChange={(e) => setOptions(e.target.value)} placeholder={"Ex.:\nParticular\nConvênio"} className="input input-sm w-full" />
          <span className="mt-1 block text-[11px] text-faint">O tipo Lista precisa de ao menos uma opção.</span>
        </label>
      ) : null}
      <label className="block text-sm">
        <span className="mb-1 block text-xs font-medium text-muted">Valor padrão (opcional)</span>
        <input name="defaultValue" defaultValue={f?.defaultValue ?? ""} className="input input-sm w-full" />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-xs font-medium text-muted">Ajuda (opcional)</span>
        <input name="helpText" defaultValue={f?.helpText ?? ""} placeholder="Texto curto que explica o campo" className="input input-sm w-full" />
      </label>
      <div className="flex flex-wrap gap-4 text-xs">
        <label className="flex items-center gap-1.5"><input type="checkbox" name="required" defaultChecked={f?.required ?? false} /> Obrigatório</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="showOn360" defaultChecked={f?.showOn360 ?? true} /> Mostrar no 360 <FieldHint label="Mostrar no 360">Exibe este campo na ficha completa do paciente (a visão 360 do contato). Desmarque para guardar o dado sem poluir a ficha.</FieldHint></label>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="showOnCard" defaultChecked={f?.showOnCard ?? false} /> Mostrar no cartão do funil <FieldHint label="Mostrar no cartão do funil">Exibe o valor no cartão do contato dentro do funil (Kanban), para ver sem abrir a ficha. Ex.: origem do lead.</FieldHint></label>
      </div>
    </>
  );
}
