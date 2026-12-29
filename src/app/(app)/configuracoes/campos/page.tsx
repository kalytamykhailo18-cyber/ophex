import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { createField, updateField, archiveField, moveField } from "@/lib/actions/custom-fields";
import { fieldTypeLabel, CUSTOM_FIELD_ENTITIES, DEFAULT_ENTITY, isCustomFieldEntity, entityLabel } from "@/lib/custom-fields";
import type { CustomField } from "@/db/schema";
import PageHeader from "@/components/PageHeader";
import ToastForm from "@/components/ui/ToastForm";
import { SubmitButton } from "@/components/ui/SubmitButton";
import CustomFieldInputs from "@/components/configuracoes/CustomFieldInputs";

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
    <div className="stagger mx-auto max-w-5xl">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Campos personalizados" subtitle={subtitle} />

      {/* Abas por entidade (view-switcher -> estilo navegador .vtabs) */}
      <div className="vtabs mb-5" role="tablist" aria-label="Entidade dos campos">
        {CUSTOM_FIELD_ENTITIES.map((e) => {
          const activeTab = e.value === entity;
          const href = e.value === DEFAULT_ENTITY ? "/configuracoes/campos" : `/configuracoes/campos?entity=${e.value}`;
          return (
            <Link
              key={e.value}
              href={href}
              role="tab"
              data-entity-tab={e.value}
              aria-selected={activeTab}
              aria-current={activeTab ? "page" : undefined}
              className="vtab"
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
          <p className="text-xs font-medium text-faint">Novo campo · {entityLabel(entity)}</p>
          <CustomFieldInputs />
          <SubmitButton className="btn btn-sm btn-primary w-full" pendingLabel="Adicionando...">Adicionar campo</SubmitButton>
          <p className="text-[11px] text-faint">O tipo Lista usa as opções que você escrever (uma por linha). Tornar obrigatório vale para novos preenchimentos; registros antigos ficam marcados como pendentes, nunca quebram.</p>
        </ToastForm>

        {/* Lista */}
        <div className="stagger-cards space-y-3" data-fields-list>
          <h2 className="text-sm font-semibold">Campos ativos</h2>
          {active.length === 0 ? (
            <p className="text-sm text-faint">Nenhum campo ainda. Crie um ao lado.</p>
          ) : (
            active.map((f, i) => <FieldRow key={f.id} f={f} isFirst={i === 0} isLast={i === active.length - 1} />)
          )}

          {archived.length > 0 && (
            <>
              <h2 className="mt-5 text-sm font-semibold text-muted">Arquivados</h2>
              {archived.map((f) => (
                <div key={f.id} className="card flex items-center justify-between p-3 text-sm text-muted">
                  <span>{f.label} <span className="text-faint">({fieldTypeLabel(f.type)})</span></span>
                  <form action={archiveField}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-xs btn-ghost" pendingLabel="Reativando...">Reativar</SubmitButton></form>
                </div>
              ))}
              <p className="text-[11px] text-faint">Campos arquivados somem do cadastro, mas os valores já preenchidos continuam guardados.</p>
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
          <p className="mt-0.5 text-xs text-faint">{fieldTypeLabel(f.type)} · chave <code className="text-muted">{f.key}</code> · {f.showOn360 ? "visível no registro" : "oculto no registro"}{f.showOnCard ? " · no cartão" : ""}</p>
          {f.type === "select" && f.options.length > 0 && <p className="mt-1 text-xs text-faint">Opções: {f.options.join(", ")}</p>}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <form action={moveField}>
            <input type="hidden" name="id" value={f.id} /><input type="hidden" name="dir" value="up" />
            <SubmitButton disabled={isFirst} pendingLabel="" aria-label="Mover para cima" data-move-up className="btn btn-xs btn-ghost disabled:opacity-30">↑</SubmitButton>
          </form>
          <form action={moveField}>
            <input type="hidden" name="id" value={f.id} /><input type="hidden" name="dir" value="down" />
            <SubmitButton disabled={isLast} pendingLabel="" aria-label="Mover para baixo" data-move-down className="btn btn-xs btn-ghost disabled:opacity-30">↓</SubmitButton>
          </form>
          <form action={archiveField}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-xs btn-danger-ghost" pendingLabel="Arquivando...">Arquivar</SubmitButton></form>
        </div>
      </div>
      <details className="mt-2">
        <summary className="link w-fit cursor-pointer text-xs">Editar</summary>
        <ToastForm action={updateField} className="anim-field mt-3 space-y-3 border-t border-line pt-3">
          <input type="hidden" name="id" value={f.id} />
          <CustomFieldInputs f={f} />
          <SubmitButton className="btn btn-xs btn-primary" pendingLabel="Salvando...">Salvar alterações</SubmitButton>
        </ToastForm>
      </details>
    </div>
  );
}

