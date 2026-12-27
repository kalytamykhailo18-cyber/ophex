"use client";

import { useRef, useState } from "react";
import { issueClinicalDocument } from "@/lib/actions/clinical-documents";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

// Emitir documento clínico (atestado/declaração/relatório). Os marcadores do
// modelo que o sistema conhece já vêm preenchidos; marcadores livres ({{dias}},
// {{cid}}...) ficam no texto para o profissional completar. O risco real: emitir
// esquecendo um marcador, e o paciente receber um atestado com "{{dias}}" literal.
// Então, ao emitir, varre o corpo e, se ainda houver {{...}}, confirma antes —
// listando o que falta — para o profissional voltar e preencher ou emitir ciente.
export default function IssueDocumentForm({
  patientId,
  templateId,
  kind,
  title,
  body,
  kinds,
}: {
  patientId: string;
  templateId: string;
  kind: string;
  title: string;
  body: string;
  kinds: { value: string; label: string }[];
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [leftover, setLeftover] = useState<string[]>([]);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (confirmed.current) {
      confirmed.current = false; // já confirmado: deixa emitir
      return;
    }
    const form = formRef.current;
    if (!form) return;
    if (!form.reportValidity()) return;
    const bodyVal = (form.elements.namedItem("body") as HTMLTextAreaElement | null)?.value ?? "";
    const found = Array.from(bodyVal.matchAll(/\{\{\s*\w+\s*\}\}/g)).map((m) => m[0].replace(/\s+/g, ""));
    const unique = Array.from(new Set(found));
    if (unique.length === 0) return; // nada pendente: segue o envio normal
    e.preventDefault();
    setLeftover(unique);
    setOpen(true);
  }

  return (
    <form ref={formRef} action={issueClinicalDocument} onSubmit={onSubmit} className="space-y-3" data-doc-issue-form>
      <input type="hidden" name="patientId" value={patientId} />
      <input type="hidden" name="templateId" value={templateId} />
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-xs">Tipo
          <select name="kind" defaultValue={kind} className="select select-sm w-full" data-doc-kind>
            {kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        </label>
        <label className="block text-xs sm:col-span-2">Título
          <input name="title" defaultValue={title} maxLength={160} className="input input-sm w-full" data-doc-title />
        </label>
      </div>
      <label className="block text-xs">Texto do documento
        <textarea name="body" defaultValue={body} rows={7} className="input w-full text-sm" data-doc-body />
      </label>
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Emitindo..." data-doc-issue-save>Emitir documento</SubmitButton>

      <ConfirmDialog
        open={open}
        pending={submitting}
        title="Emitir com marcadores não preenchidos?"
        description={
          <>
            O texto ainda tem {leftover.length === 1 ? "um marcador" : "marcadores"} que não {leftover.length === 1 ? "foi preenchido" : "foram preenchidos"} e vai aparecer assim mesmo no documento:
            <span className="mt-2 block font-mono text-xs text-ink" data-doc-leftover>{leftover.join("  ")}</span>
            <span className="mt-2 block">Volte e preencha, ou emita ciente de que ficará literal.</span>
          </>
        }
        confirmLabel="Emitir mesmo assim"
        cancelLabel="Voltar e preencher"
        onConfirm={() => {
          confirmed.current = true;
          setSubmitting(true);
          formRef.current?.requestSubmit();
        }}
        onClose={() => {
          if (!submitting) setOpen(false);
        }}
      />
    </form>
  );
}
