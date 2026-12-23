import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { createField, updateField, archiveField, moveField } from "@/lib/actions/custom-fields";
import { FIELD_TYPES, fieldTypeLabel, CUSTOM_FIELD_ENTITIES, DEFAULT_ENTITY, isCustomFieldEntity, entityLabel } from "@/lib/custom-fields";
import type { CustomField } from "@/db/schema";
import PageHeader from "@/components/PageHeader";
import ToastForm from "@/components/ui/ToastForm";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { FieldHint } from "@/components/ui/FieldHint";

export const metadata = { title: "Campos personalizados" };

type SP = { entity?: string };

export default async function CustomFieldsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  const sp = await searchParams;
  const entity = sp.entity && isCustomFieldEntity(sp.entity) ? sp.entity : DEFAULT_ENTITY;
  const fields = await listFieldDefs(user, { entity });
  const active = fields.filter((f) => !f.archivedAt);
  const archived = fields.filter((f) => f.archivedAt);
  const subtitle =
    entity === "appointment"
      ? "Adicione campos do seu jeito ao agendamento, sem programar. Eles aparecem no detalhe da consulta."
      : "Adicione campos do seu jeito ao cadastro do contato, sem programar. Eles aparecem no contato 360.";

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Campos personalizados" subtitle={subtitle} />

      {/* Abas por entidade */}
      <div className="mb-5 flex gap-1 border-b border-black/10">
        {CUSTOM_FIELD_ENTITIES.map((e) => {
          const activeTab = e.value === entity;
          const href = e.value === DEFAULT_ENTITY ? "/configuracoes/campos" : `/configuracoes/campos?entity=${e.value}`;
          return (
            <Link
              key={e.value}
              href={href}
              data-entity-tab={e.value}
              aria-current={activeTab ? "page" : undefined}
              className={`-mb-px border-b-2 px-3 py-2 text-sm ${activeTab ? "border-brand font-semibold text-brand" : "border-transparent opacity-60 hover:opacity-100"}`}
            >
              {e.label}
            </Link>
          );
        })}
      </div>

      <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
        {/* Criar */}
        <ToastForm action={createField} className="card h-fit space-y-3 p-4">
          <input type="hidden" name="entity" value={entity} />
          <p className="text-xs font-medium opacity-60">Novo campo · {entityLabel(entity)}</p>
          <FieldInputs />
          <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Adicionando...">Adicionar campo</SubmitButton>
          <p className="text-[11px] opacity-50">O tipo Lista usa as opções que você escrever (uma por linha). Tornar obrigatório vale para novos preenchimentos; registros antigos ficam marcados como pendentes, nunca quebram.</p>
        </ToastForm>

        {/* Lista */}
        <div className="space-y-3" data-fields-list>
          <h2 className="text-sm font-semibold">Campos ativos</h2>
          {active.length === 0 ? (
            <p className="text-sm opacity-60">Nenhum campo ainda. Crie um ao lado.</p>
          ) : (
            active.map((f, i) => <FieldRow key={f.id} f={f} isFirst={i === 0} isLast={i === active.length - 1} />)
          )}

          {archived.length > 0 && (
            <>
              <h2 className="mt-5 text-sm font-semibold opacity-70">Arquivados</h2>
              {archived.map((f) => (
                <div key={f.id} className="card flex items-center justify-between p-3 text-sm opacity-70">
                  <span>{f.label} <span className="opacity-50">({fieldTypeLabel(f.type)})</span></span>
                  <form action={archiveField}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-xs btn-ghost" pendingLabel="Reativando...">Reativar</SubmitButton></form>
                </div>
              ))}
              <p className="text-[11px] opacity-50">Campos arquivados somem do cadastro, mas os valores já preenchidos continuam guardados.</p>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function FieldRow({ f, isFirst, isLast }: { f: CustomField; isFirst: boolean; isLast: boolean }) {
  return (
    <div className="card p-4" data-field-key={f.key}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{f.label} {f.required && <span className="badge badge-warn ml-1">obrigatório</span>}</p>
          <p className="mt-0.5 text-xs opacity-60">{fieldTypeLabel(f.type)} · chave <code className="opacity-70">{f.key}</code> · {f.showOn360 ? "visível no registro" : "oculto no registro"}{f.showOnCard ? " · no cartão" : ""}</p>
          {f.type === "select" && f.options.length > 0 && <p className="mt-1 text-xs opacity-50">Opções: {f.options.join(", ")}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <form action={moveField}>
            <input type="hidden" name="id" value={f.id} /><input type="hidden" name="dir" value="up" />
            <SubmitButton disabled={isFirst} aria-label="Mover para cima" data-move-up className="btn btn-xs btn-ghost disabled:opacity-30">↑</SubmitButton>
          </form>
          <form action={moveField}>
            <input type="hidden" name="id" value={f.id} /><input type="hidden" name="dir" value="down" />
            <SubmitButton disabled={isLast} aria-label="Mover para baixo" data-move-down className="btn btn-xs btn-ghost disabled:opacity-30">↓</SubmitButton>
          </form>
          <form action={archiveField}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-xs btn-ghost text-red-700" pendingLabel="Arquivando...">Arquivar</SubmitButton></form>
        </div>
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-xs text-brand">Editar</summary>
        <ToastForm action={updateField} className="mt-3 space-y-3 border-t border-black/5 pt-3">
          <input type="hidden" name="id" value={f.id} />
          <FieldInputs f={f} />
          <SubmitButton className="btn btn-xs btn-primary" pendingLabel="Salvando...">Salvar alterações</SubmitButton>
        </ToastForm>
      </details>
    </div>
  );
}

function FieldInputs({ f }: { f?: CustomField }) {
  return (
    <>
      <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Nome do campo</span>
        <input name="label" required maxLength={80} defaultValue={f?.label ?? ""} placeholder="Ex.: Convênio, Indicação" className="input input-sm w-full" /></label>
      <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Tipo</span>
        <select name="type" defaultValue={f?.type ?? "text"} className="input input-sm w-full">{FIELD_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</select></label>
      <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Opções (para Lista, uma por linha)</span>
        <textarea name="options" rows={2} defaultValue={(f?.options ?? []).join("\n")} className="input input-sm w-full" /></label>
      <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Valor padrão (opcional)</span>
        <input name="defaultValue" defaultValue={f?.defaultValue ?? ""} className="input input-sm w-full" /></label>
      <label className="block text-sm"><span className="mb-1 block text-xs font-medium opacity-60">Ajuda (opcional)</span>
        <input name="helpText" defaultValue={f?.helpText ?? ""} placeholder="Texto curto que explica o campo" className="input input-sm w-full" /></label>
      <div className="flex flex-wrap gap-4 text-xs">
        <label className="flex items-center gap-1.5"><input type="checkbox" name="required" defaultChecked={f?.required ?? false} /> Obrigatório</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="showOn360" defaultChecked={f?.showOn360 ?? true} /> Mostrar no 360 <FieldHint label="Mostrar no 360">Exibe este campo na ficha completa do paciente (a visão 360 do contato). Desmarque para guardar o dado sem poluir a ficha.</FieldHint></label>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="showOnCard" defaultChecked={f?.showOnCard ?? false} /> Mostrar no cartão do funil <FieldHint label="Mostrar no cartão do funil">Exibe o valor no cartão do contato dentro do funil (Kanban), para ver sem abrir a ficha. Ex.: origem do lead.</FieldHint></label>
      </div>
    </>
  );
}
