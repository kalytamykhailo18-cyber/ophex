"use client";

import { useRef, useState } from "react";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { archiveStage } from "@/lib/actions/pipelines";

// Arquivar uma etapa remaneja TODOS os contatos dela para outra etapa e isso não
// se desfaz ao reativar (os contatos ficam onde foram movidos). Por isso, quando
// a etapa tem contatos, confirmamos antes (§137), mostrando quantos vão para onde
// — mesmo padrão do arquivar-funil. Etapa vazia segue em um clique (nada a mover).
// A action redireciona, então o envio é nativo via requestSubmit, preservando a
// navegação, e o seletor de destino continua escolhido pelo usuário no formulário.
export default function StageArchiveForm({
  stageId,
  stageLabel,
  count,
  targets,
}: {
  stageId: string;
  stageLabel: string;
  count: number;
  targets: { key: string; label: string }[];
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const [reassignTo, setReassignTo] = useState(targets[0]?.key ?? "");
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const targetLabel = targets.find((t) => t.key === reassignTo)?.label ?? "";

  function onTrigger() {
    if (count > 0) {
      setOpen(true);
      return;
    }
    setSubmitting(true);
    formRef.current?.requestSubmit();
  }

  return (
    <>
      <form ref={formRef} action={archiveStage} className="mt-2 flex flex-wrap items-center gap-2 border-t border-black/5 pt-2 text-xs">
        <input type="hidden" name="id" value={stageId} />
        <span className="opacity-60">Arquivar e mover os {count} contato(s) para</span>
        <select
          name="reassignTo"
          value={reassignTo}
          onChange={(e) => setReassignTo(e.target.value)}
          className="input input-xs w-40"
          aria-label="Etapa de destino dos contatos"
        >
          {targets.map((t) => (
            <option key={t.key} value={t.key}>{t.label}</option>
          ))}
        </select>
        <button
          type="button"
          className="btn btn-xs btn-danger-ghost"
          onClick={onTrigger}
          disabled={submitting}
          aria-haspopup={count > 0 ? "dialog" : undefined}
          data-stage-archive={stageId}
        >
          {submitting ? "Arquivando..." : "Arquivar etapa"}
        </button>
      </form>
      <ConfirmDialog
        open={open}
        danger
        pending={submitting}
        title="Arquivar esta etapa?"
        description={
          <>
            A etapa <strong>{stageLabel}</strong> sai do funil e os <strong>{count}</strong> contato(s) nela passam para <strong>{targetLabel}</strong>.
            {" "}Reativar a etapa depois não traz esses contatos de volta automaticamente.
          </>
        }
        confirmLabel="Arquivar etapa"
        cancelLabel="Voltar"
        onConfirm={() => {
          setSubmitting(true);
          formRef.current?.requestSubmit();
        }}
        onClose={() => {
          if (!submitting) setOpen(false);
        }}
      />
    </>
  );
}
