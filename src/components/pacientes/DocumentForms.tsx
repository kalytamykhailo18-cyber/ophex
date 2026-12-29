"use client";

import { useActionState, useEffect, useState } from "react";
import { uploadDocument, replaceDocument, recordDownload, attachFromInbox, type DocState } from "@/lib/actions/documents";
import { DOC_CATEGORIES } from "@/lib/documents";
import { IconPlus } from "@/components/icons";
import { useRevealFocus } from "@/components/ui/useRevealFocus";
import { Spinner } from "@/components/ui/SubmitButton";

function Feedback({ state }: { state: DocState }) {
  if (state?.error) return <p className="anim-field rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>;
  if (state?.info) return <p className="anim-field rounded-lg bg-success-50 px-3 py-2 text-sm text-success">{state.info}</p>;
  return null;
}

function categoryOptions(administrativeOnly: boolean) {
  return DOC_CATEGORIES.filter((c) => (administrativeOnly ? c.administrative : true));
}

// Enviar documento com validação de tipo/tamanho e verificação (spec 8.6).
export function UploadForm({ patientId, administrativeOnly }: { patientId: string; administrativeOnly: boolean }) {
  const [state, action, pending] = useActionState(uploadDocument, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  useEffect(() => {
    if (state?.ok) panelRef.current?.reset();
  }, [state, panelRef]);

  if (!open) {
    return (
      <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-primary">
        <IconPlus className="h-4 w-4" /> Enviar documento
      </button>
    );
  }
  return (
    <form ref={panelRef} action={action} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <input type="hidden" name="patientId" value={patientId} />
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <label className="label">Arquivo</label>
          <input id="up-file" name="fileName" required placeholder="Ex.: laudo-ressonancia.pdf" className="input" />
        </div>
        <div className="w-28">
          <label className="label">Tamanho (KB)</label>
          <input id="up-size" name="sizeKb" type="number" min={0} defaultValue={512} className="input" />
        </div>
      </div>
      <div>
        <label className="label">Categoria</label>
        <select id="up-cat" name="category" required className="select" defaultValue="">
          <option value="" disabled>Escolher categoria</option>
          {categoryOptions(administrativeOnly).map((c) => (
            <option key={c.name} value={c.name}>{c.name}{c.administrative ? " (administrativo)" : ""}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="label">Observação</label>
        <input name="note" placeholder="Opcional" className="input" />
      </div>
      <p className="text-[11px] text-faint">Tipos aceitos: PDF, imagem (PNG/JPG) ou texto (TXT/DOC). O arquivo é verificado no envio; o armazenamento real entra com o módulo de arquivos.</p>
      <Feedback state={state} />
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Enviando..." : "Enviar"}</button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Fechar</button>
      </div>
    </form>
  );
}

// Substituir por nova versão.
export function ReplaceForm({ documentId }: { documentId: string }) {
  const [state, action, pending] = useActionState(replaceDocument, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  useEffect(() => {
    if (state?.ok) { panelRef.current?.reset(); setOpen(false); }
  }, [state, panelRef]);

  if (!open) return <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-ghost">Substituir</button>;
  return (
    <form ref={panelRef} action={action} className="anim-field mt-2 space-y-2 rounded-lg border border-line bg-surface-2 p-2">
      <input type="hidden" name="id" value={documentId} />
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <label className="label">Novo arquivo</label>
          <input name="fileName" required placeholder="Ex.: laudo-ressonancia-v2.pdf" className="input" />
        </div>
        <div className="w-24">
          <label className="label">KB</label>
          <input name="sizeKb" type="number" min={0} defaultValue={512} className="input" />
        </div>
      </div>
      <Feedback state={state} />
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Salvando..." : "Salvar versão"}</button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}

// Download auditado.
export function DownloadButton({ documentId }: { documentId: string }) {
  const [state, action, pending] = useActionState(recordDownload, undefined);
  return (
    <form action={action} className="inline">
      <input type="hidden" name="id" value={documentId} />
      <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-outline" title="Baixar (auditado)">{pending && <Spinner className="mr-2" />}{pending ? "Baixando..." : "Baixar"}</button>
      {state?.info ? <span className="ml-2 text-[11px] text-success">{state.info}</span> : null}
      {state?.error ? <span className="ml-2 text-[11px] text-danger">{state.error}</span> : null}
    </form>
  );
}

// Anexar ao prontuário um arquivo recebido do paciente (inbox).
export function AttachInboxForm({ patientId }: { patientId: string }) {
  const [state, action, pending] = useActionState(attachFromInbox, undefined);
  const [open, setOpen] = useState(false);
  const { triggerRef, panelRef } = useRevealFocus(open, undefined, { onClose: () => setOpen(false) });
  useEffect(() => {
    if (state?.ok) panelRef.current?.reset();
  }, [state, panelRef]);

  if (!open) return <button ref={triggerRef} onClick={() => setOpen(true)} className="btn btn-sm btn-outline">Anexar arquivo recebido</button>;
  return (
    <form ref={panelRef} action={action} className="anim-field space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <input type="hidden" name="patientId" value={patientId} />
      <div>
        <label className="label">Arquivo recebido no inbox</label>
        <input id="inbox-file" name="fileName" required placeholder="Ex.: foto-receita-paciente.jpg" className="input" />
      </div>
      <div>
        <label className="label">Categoria</label>
        <select id="inbox-cat" name="category" className="select" defaultValue="Outro (clínico)">
          {DOC_CATEGORIES.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
        </select>
      </div>
      <p className="text-[11px] text-faint">Puxa um arquivo que o paciente enviou pelo WhatsApp/inbox e o anexa ao prontuário. Notifica o clínico responsável (fase de notificações).</p>
      <Feedback state={state} />
      <div className="flex gap-2">
        <button type="submit" disabled={pending} aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-sm btn-primary">{pending && <Spinner className="mr-2" />}{pending ? "Anexando..." : "Anexar"}</button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Fechar</button>
      </div>
    </form>
  );
}
