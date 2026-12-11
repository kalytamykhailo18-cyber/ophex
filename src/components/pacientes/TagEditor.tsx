"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { applyTag, removeTag } from "@/lib/actions/tags";

type Tag = { id: string; name: string; color: string };

// Editor de etiquetas do contato: chips removíveis + adicionar por nome (com
// sugestões das etiquetas já existentes na empresa). Aparece no cabeçalho do
// contato (spec 14.4: etiquetas visíveis onde o contato aparece).
export default function TagEditor({
  patientId,
  tags,
  catalog,
}: {
  patientId: string;
  tags: Tag[];
  catalog: Tag[];
}) {
  const [state, action, pending] = useActionState(applyTag, undefined);
  const [adding, setAdding] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state?.ok) {
      formRef.current?.reset();
      setAdding(false);
    }
  }, [state]);

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
      <span className="text-xs font-medium text-muted">Etiquetas</span>
      {tags.length === 0 ? <span className="text-xs text-faint">Nenhuma</span> : null}
      {tags.map((t) => (
        <span key={t.id} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-white" style={{ backgroundColor: t.color }}>
          {t.name}
          <form action={removeTag} className="inline">
            <input type="hidden" name="patientId" value={patientId} />
            <input type="hidden" name="tagId" value={t.id} />
            <button type="submit" aria-label={`Remover etiqueta ${t.name}`} className="ml-0.5 rounded-full px-1 leading-none hover:bg-black/20">×</button>
          </form>
        </span>
      ))}

      {adding ? (
        <form ref={formRef} action={action} className="inline-flex items-center gap-1">
          <input type="hidden" name="patientId" value={patientId} />
          <input
            name="name"
            list="tag-catalog"
            required
            maxLength={40}
            placeholder="Nome da etiqueta"
            className="input input-sm w-40"
            autoFocus
          />
          <datalist id="tag-catalog">
            {catalog.map((t) => <option key={t.id} value={t.name} />)}
          </datalist>
          <button type="submit" disabled={pending} className="btn btn-xs btn-primary">Adicionar</button>
          <button type="button" onClick={() => setAdding(false)} className="btn btn-xs btn-ghost">Cancelar</button>
        </form>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="btn btn-xs btn-outline">+ Etiqueta</button>
      )}
      {state?.error ? <span className="text-xs text-danger">{state.error}</span> : null}
    </div>
  );
}
