"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import {
  createTemplate,
  updateTemplateMeta,
  addSection,
  addVital,
  addFavorite,
  type TemplateState,
} from "@/lib/actions/templates";
import { IconPlus } from "@/components/icons";

function Err({ state }: { state: TemplateState }) {
  if (state?.error) return <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p>;
  return null;
}

// Criar um novo modelo clínico (spec 8.8).
export function TemplateCreateForm() {
  const [state, action, pending] = useActionState(createTemplate, undefined);
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="btn btn-sm btn-primary">
        <IconPlus className="h-4 w-4" /> Novo modelo
      </button>
    );
  }
  return (
    <form action={action} className="space-y-2 rounded-xl border border-line bg-surface-2 p-3">
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label className="label">Nome</label>
          <input name="name" required placeholder="Ex.: Evolução ortopédica" className="input" />
        </div>
        <div>
          <label className="label">Tipo</label>
          <select name="kind" className="select" defaultValue="encounter">
            <option value="encounter">Atendimento / evolução</option>
            <option value="anamnesis">Anamnese</option>
            <option value="procedure_note">Nota de procedimento</option>
          </select>
        </div>
        <div>
          <label className="label">Especialidade</label>
          <input name="specialty" placeholder="Opcional (ex.: Ortopedia)" className="input" />
        </div>
        <div>
          <label className="label">Tipo de consulta padrão</label>
          <input name="appointmentType" placeholder="Opcional (ex.: Retorno)" className="input" />
        </div>
      </div>
      <Err state={state} />
      <div className="flex gap-2">
        <button type="submit" disabled={pending} className="btn btn-sm btn-primary">{pending ? "Criando..." : "Criar modelo"}</button>
        <button type="button" onClick={() => setOpen(false)} className="btn btn-sm btn-outline">Cancelar</button>
      </div>
    </form>
  );
}

export function TemplateMetaForm({
  template,
}: {
  template: { id: string; name: string; specialty: string | null; appointmentType: string | null };
}) {
  const [state, action, pending] = useActionState(updateTemplateMeta, undefined);
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="id" value={template.id} />
      <div className="grid gap-2 sm:grid-cols-3">
        <div>
          <label className="label">Nome</label>
          <input name="name" required defaultValue={template.name} className="input" />
        </div>
        <div>
          <label className="label">Especialidade</label>
          <input name="specialty" defaultValue={template.specialty ?? ""} placeholder="Opcional" className="input" />
        </div>
        <div>
          <label className="label">Tipo de consulta</label>
          <input name="appointmentType" defaultValue={template.appointmentType ?? ""} placeholder="Opcional" className="input" />
        </div>
      </div>
      <Err state={state} />
      <div className="flex items-center gap-2">
        <button type="submit" disabled={pending} className="btn btn-sm btn-outline">{pending ? "Salvando..." : "Salvar dados"}</button>
        {state?.ok ? <span className="text-xs text-success">Salvo (nova versão)</span> : null}
      </div>
    </form>
  );
}

// Adiciona uma seção ao modelo.
export function SectionForm({ templateId }: { templateId: string }) {
  const [state, action, pending] = useActionState(addSection, undefined);
  const [type, setType] = useState("textarea");
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) { formRef.current?.reset(); setType("textarea"); }
  }, [state]);
  return (
    <form ref={formRef} action={action} className="space-y-2 rounded-lg border border-line bg-surface-2 p-3">
      <input type="hidden" name="id" value={templateId} />
      <div className="grid gap-2 sm:grid-cols-2">
        <div>
          <label className="label">Nome da seção</label>
          <input name="label" required placeholder="Ex.: Queixa principal" className="input" />
        </div>
        <div>
          <label className="label">Tipo de campo</label>
          <select name="type" value={type} onChange={(e) => setType(e.target.value)} className="select">
            <option value="textarea">Texto longo</option>
            <option value="text">Texto curto</option>
            <option value="select">Lista de opções</option>
          </select>
        </div>
      </div>
      {type === "select" ? (
        <div>
          <label className="label">Opções (separadas por vírgula)</label>
          <input name="options" placeholder="Ex.: Leve, Moderada, Intensa" className="input" />
        </div>
      ) : null}
      <div>
        <label className="label">Texto padrão</label>
        <input name="defaultText" placeholder="Opcional: já preenche a seção" className="input" />
      </div>
      <label className="flex items-center gap-2 text-sm text-ink">
        <input type="checkbox" name="required" value="1" className="h-4 w-4 rounded border-line-strong" />
        Seção obrigatória
      </label>
      <Err state={state} />
      <button type="submit" disabled={pending} className="btn btn-sm btn-primary">{pending ? "..." : "Adicionar seção"}</button>
    </form>
  );
}

// Adiciona um sinal vital com unidade e faixa normal (dirige o destaque em 8.2).
export function VitalForm({ templateId }: { templateId: string }) {
  const [state, action, pending] = useActionState(addVital, undefined);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);
  return (
    <form ref={formRef} action={action} className="flex flex-wrap items-end gap-2 rounded-lg border border-line bg-surface-2 p-3">
      <input type="hidden" name="id" value={templateId} />
      <div className="flex-1 min-w-[8rem]">
        <label className="label">Sinal vital</label>
        <input name="label" required placeholder="Ex.: Pressão sistólica" className="input" />
      </div>
      <div className="w-20">
        <label className="label">Unidade</label>
        <input name="unit" placeholder="mmHg" className="input" />
      </div>
      <div className="w-20">
        <label className="label">Mín.</label>
        <input name="min" inputMode="decimal" placeholder="90" className="input" />
      </div>
      <div className="w-20">
        <label className="label">Máx.</label>
        <input name="max" inputMode="decimal" placeholder="140" className="input" />
      </div>
      <button type="submit" disabled={pending} className="btn btn-sm btn-primary">{pending ? "..." : "Adicionar"}</button>
      {state?.error ? <p className="w-full rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
    </form>
  );
}

// Adiciona um favorito clínico (medicamento ou procedimento).
export function FavoriteForm({ kind }: { kind: "medication" | "procedure" }) {
  const [state, action, pending] = useActionState(addFavorite, undefined);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);
  return (
    <form ref={formRef} action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="kind" value={kind} />
      <div className="flex-1 min-w-[8rem]">
        <label className="label">{kind === "medication" ? "Medicamento" : "Procedimento"}</label>
        <input name="name" required placeholder={kind === "medication" ? "Ex.: Dipirona 1g" : "Ex.: Infiltração"} className="input" />
      </div>
      <div className="flex-1 min-w-[8rem]">
        <label className="label">Detalhe</label>
        <input name="detail" placeholder="Opcional" className="input" />
      </div>
      <button type="submit" disabled={pending} className="btn btn-sm btn-outline">{pending ? "..." : "Adicionar"}</button>
      {state?.error ? <p className="w-full rounded-lg bg-danger-50 px-3 py-2 text-sm text-danger">{state.error}</p> : null}
    </form>
  );
}
