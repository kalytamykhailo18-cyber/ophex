"use client";

import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { applyTag, removeTag } from "@/lib/actions/tags";
import { useToast } from "@/components/ui/Toast";
import { SubmitButton } from "@/components/ui/SubmitButton";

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
  const [state, action] = useActionState(applyTag, undefined);
  const [adding, setAdding] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const toast = useToast();
  const router = useRouter();
  const [removing, startRemove] = useTransition();
  const [removingId, setRemovingId] = useState<string | null>(null);
  const lastShown = useRef<typeof state>(undefined);

  // Remove uma etiqueta e oferece "Desfazer" no toast por alguns segundos
  // (spec §146: ação reversível → desfazer, não um diálogo de confirmação).
  function handleRemove(t: Tag) {
    const fd = new FormData();
    fd.set("patientId", patientId);
    fd.set("tagId", t.id);
    setRemovingId(t.id);
    startRemove(async () => {
      await removeTag(fd);
      router.refresh();
      setRemovingId(null);
      toast.toast({
        message: `Etiqueta "${t.name}" removida.`,
        kind: "info",
        action: {
          label: "Desfazer",
          onClick: () => {
            const re = new FormData();
            re.set("patientId", patientId);
            re.set("tagId", t.id);
            startRemove(async () => {
              await applyTag(undefined, re);
              router.refresh();
              toast.success(`Etiqueta "${t.name}" restaurada.`);
            });
          },
        },
      });
    });
  }

  useEffect(() => {
    if (!state || state === lastShown.current) return;
    lastShown.current = state;
    if (state.ok) {
      toast.success("Etiqueta adicionada.");
      formRef.current?.reset();
      setAdding(false);
    } else if (state.error) {
      toast.error(state.error);
    }
  }, [state, toast]);

  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
      <span className="text-xs font-medium text-muted">Etiquetas</span>
      {tags.length === 0 ? <span className="text-xs text-faint">Nenhuma</span> : null}
      {tags.map((t) => (
        <span key={t.id} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium text-white" style={{ backgroundColor: t.color }}>
          {t.name}
          <button
            type="button"
            onClick={() => handleRemove(t)}
            disabled={removing}
            aria-busy={removingId === t.id || undefined}
            data-pending={removingId === t.id ? "" : undefined}
            aria-label={`Remover etiqueta ${t.name}`}
            className="ml-0.5 rounded-full px-1 leading-none transition-colors hover:bg-black/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/70 disabled:opacity-50"
          >
            ×
          </button>
        </span>
      ))}

      {adding ? (
        <form ref={formRef} action={action} className="anim-pop origin-left inline-flex items-center gap-1">
          <input type="hidden" name="patientId" value={patientId} />
          <input
            name="name"
            list="tag-catalog"
            required
            maxLength={40}
            placeholder="Nome da etiqueta"
            className="input input-sm w-40"
            autoFocus
            onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setAdding(false); } }}
          />
          <datalist id="tag-catalog">
            {catalog.map((t) => <option key={t.id} value={t.name} />)}
          </datalist>
          <SubmitButton className="btn btn-xs btn-primary" pendingLabel="Salvando...">Adicionar</SubmitButton>
          <button type="button" onClick={() => setAdding(false)} className="btn btn-xs btn-ghost">Cancelar</button>
        </form>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="btn btn-xs btn-outline">+ Etiqueta</button>
      )}
    </div>
  );
}
