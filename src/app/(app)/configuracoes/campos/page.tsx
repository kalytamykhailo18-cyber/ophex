import Link from "next/link";
import { requireUser, requireCap } from "@/lib/guard";
import { listFieldDefs } from "@/lib/custom-fields-server";
import { createField, updateField, archiveField } from "@/lib/actions/custom-fields";
import { FIELD_TYPES, fieldTypeLabel } from "@/lib/custom-fields";
import type { CustomField } from "@/db/schema";
import PageHeader from "@/components/PageHeader";

export const metadata = { title: "Campos personalizados" };

const ERRORS: Record<string, string> = {
  field: "Informe um nome e um tipo válido para o campo.",
  options: "Um campo do tipo Lista precisa de ao menos uma opção.",
};

type SP = { err?: string };

export default async function CustomFieldsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  const sp = await searchParams;
  const fields = await listFieldDefs(user, {});
  const active = fields.filter((f) => !f.archivedAt);
  const archived = fields.filter((f) => f.archivedAt);

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Campos personalizados" subtitle="Adicione campos do seu jeito ao cadastro do contato, sem programar. Eles aparecem no contato 360.">
        <Link href="/configuracoes" className="btn btn-sm btn-ghost">Administração</Link>
      </PageHeader>

      {sp.err && <div className="mb-4 rounded-lg bg-red-50 p-3 text-sm text-red-800">{ERRORS[sp.err] ?? "Não foi possível salvar."}</div>}

      <div className="grid gap-5 lg:grid-cols-[360px_1fr]">
        {/* Criar */}
        <form action={createField} className="card h-fit space-y-3 p-4">
          <p className="text-xs font-medium opacity-60">Novo campo</p>
          <FieldInputs />
          <button type="submit" className="btn btn-sm btn-primary w-full">Adicionar campo</button>
          <p className="text-[11px] opacity-50">O tipo Lista usa as opções que você escrever (uma por linha). Tornar obrigatório vale para novos preenchimentos; registros antigos ficam marcados como pendentes, nunca quebram.</p>
        </form>

        {/* Lista */}
        <div className="space-y-3">
          <h2 className="text-sm font-semibold">Campos ativos</h2>
          {active.length === 0 ? (
            <p className="text-sm opacity-60">Nenhum campo ainda. Crie um ao lado.</p>
          ) : (
            active.map((f) => <FieldRow key={f.id} f={f} />)
          )}

          {archived.length > 0 && (
            <>
              <h2 className="mt-5 text-sm font-semibold opacity-70">Arquivados</h2>
              {archived.map((f) => (
                <div key={f.id} className="card flex items-center justify-between p-3 text-sm opacity-70">
                  <span>{f.label} <span className="opacity-50">({fieldTypeLabel(f.type)})</span></span>
                  <form action={archiveField}><input type="hidden" name="id" value={f.id} /><button type="submit" className="btn btn-xs btn-ghost">Reativar</button></form>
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

function FieldRow({ f }: { f: CustomField }) {
  return (
    <div className="card p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{f.label} {f.required && <span className="badge badge-warn ml-1">obrigatório</span>}</p>
          <p className="mt-0.5 text-xs opacity-60">{fieldTypeLabel(f.type)} · chave <code className="opacity-70">{f.key}</code> · {f.showOn360 ? "no 360" : "oculto no 360"}{f.showOnCard ? " · no cartão" : ""}</p>
          {f.type === "select" && f.options.length > 0 && <p className="mt-1 text-xs opacity-50">Opções: {f.options.join(", ")}</p>}
        </div>
        <form action={archiveField}><input type="hidden" name="id" value={f.id} /><button type="submit" className="btn btn-xs btn-ghost text-red-700">Arquivar</button></form>
      </div>
      <details className="mt-2">
        <summary className="cursor-pointer text-xs text-brand">Editar</summary>
        <form action={updateField} className="mt-3 space-y-3 border-t border-black/5 pt-3">
          <input type="hidden" name="id" value={f.id} />
          <FieldInputs f={f} />
          <button type="submit" className="btn btn-xs btn-primary">Salvar alterações</button>
        </form>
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
        <label className="flex items-center gap-1.5"><input type="checkbox" name="showOn360" defaultChecked={f?.showOn360 ?? true} /> Mostrar no 360</label>
        <label className="flex items-center gap-1.5"><input type="checkbox" name="showOnCard" defaultChecked={f?.showOnCard ?? false} /> Mostrar no cartão do funil</label>
      </div>
    </>
  );
}
