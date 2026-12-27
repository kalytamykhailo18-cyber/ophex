"use client";

import { useState } from "react";
import { classifyDocMarkers } from "@/lib/clinical-documents";

// Corpo do modelo de documento com classificação ao vivo dos marcadores {{...}}:
// quais serão preenchidos automaticamente e quais ficarão literais (para o
// profissional completar). Ajuda a pegar erros de digitação em {{paciente}} etc.
// antes de o documento sair com "{{Paciente}}" no meio do texto.
export default function DocTemplateBodyField({ defaultValue }: { defaultValue: string }) {
  const [body, setBody] = useState(defaultValue);
  const { recognized, manual } = classifyDocMarkers(body);
  const chip = (k: string) => `{{${k}}}`;

  return (
    <div>
      <label className="block text-xs">Corpo do modelo
        <textarea
          name="body"
          required
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={6}
          className="input w-full text-sm"
          data-template-body
          placeholder="Ex.: Atesto que {{paciente}} esteve em atendimento em {{data}}. Dr(a). {{profissional}} — {{clinica}}."
        />
      </label>
      <p className="text-xs text-faint">Marcadores: {"{{paciente}}"}, {"{{data}}"}, {"{{profissional}}"}, {"{{clinica}}"} são preenchidos ao emitir. Outros marcadores ficam no texto para o profissional completar.</p>
      {(recognized.length > 0 || manual.length > 0) && (
        <div className="anim-field mt-1.5 space-y-1 text-[11px]" data-marker-hint>
          {recognized.length > 0 ? (
            <p className="text-success" data-markers-recognized>
              Preenchidos automaticamente: {recognized.map(chip).join(", ")}
            </p>
          ) : null}
          {manual.length > 0 ? (
            <p className="text-warn" data-markers-manual>
              Mantidos para preencher à mão: {manual.map(chip).join(", ")}. Se algum deveria ser automático, confira a grafia (sem acento, minúsculas).
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
