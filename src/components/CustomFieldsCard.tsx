// Campos personalizados (spec 14.4 / Fase 6.1): exibe e, para quem edita, grava os
// valores de um registro (contato, agendamento, ...). Renderizador único reusado
// pelo contato 360 e pelo detalhe da consulta — o registro é abstraído por `action`
// (server action) e `hidden` (o id do registro que a action espera).
import { formatValue, editValue, validateValue } from "@/lib/custom-fields";
import type { CustomField } from "@/db/schema";
import { SubmitButton } from "@/components/ui/SubmitButton";

// Valor que o input deve exibir para um campo deste registro. Quando o registro
// ainda não tem valor guardado e a definição traz um padrão (defaultValue), o
// input nasce pré-preenchido com esse padrão — era o propósito do campo "Valor
// padrão" no construtor (createField/updateField o guardam e validam), mas nenhum
// consumidor o aplicava: ficava inerte. O padrão é guardado CRU (ex.: "10,50" para
// Valor); passamos por validateValue→editValue para chegar à MESMA forma que um
// valor salvo mostraria no input (centavos→reais, vírgula→ponto). É só pré-preencher
// para digitação: nada é persistido até o usuário salvar (sem salvamento silencioso).
function inputValue(f: CustomField, stored: string | undefined): string {
  if (stored !== undefined && stored !== "") return editValue(f, stored);
  const raw = (f.defaultValue ?? "").trim();
  if (!raw) return "";
  const d = validateValue(f, raw);
  return d.ok ? editValue(f, d.value) : "";
}

export default function CustomFieldsCard({
  defs,
  values,
  canEdit,
  action,
  hidden,
  err,
  ok,
  title = "Campos personalizados",
}: {
  defs: CustomField[];
  values: Record<string, string>;
  canEdit: boolean;
  action: (formData: FormData) => void | Promise<void>;
  hidden: { name: string; value: string };
  err?: string;
  ok?: string;
  title?: string;
}) {
  if (!canEdit) {
    return (
      <div className="card card-pad space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{title}</div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
          {defs.map((f) => (
            <div key={f.id}>
              <dt className="text-xs text-faint">{f.label}</dt>
              <dd className="text-ink">{formatValue(f, values[f.key])}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
  return (
    <form action={action} className="card card-pad space-y-3">
      <input type="hidden" name={hidden.name} value={hidden.value} />
      <div className="text-[11px] font-semibold uppercase tracking-wide text-faint">{title}</div>
      {err ? <div className="anim-field rounded-lg border border-danger/30 bg-danger-50 p-2 text-sm text-danger" role="alert">{err}</div> : ok ? <div className="anim-field rounded-lg border border-success/30 bg-success-50 p-2 text-sm text-success" role="status" data-custom-fields-ok>{ok}</div> : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {defs.map((f) => {
          const name = `cf_${f.key}`;
          const cur = inputValue(f, values[f.key]);
          return (
            <label key={f.id} className="block text-sm">
              <span className="mb-1 block text-xs font-medium text-faint">{f.label}{f.required ? " *" : ""}</span>
              {f.type === "select" ? (
                <select name={name} defaultValue={cur} className="input input-sm w-full" required={f.required}>
                  <option value="">—</option>
                  {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input
                  name={name}
                  defaultValue={cur}
                  required={f.required}
                  type={f.type === "number" || f.type === "currency" ? "number" : f.type === "date" ? "date" : f.type === "phone" ? "tel" : "text"}
                  step={f.type === "currency" ? "0.01" : undefined}
                  className="input input-sm w-full"
                />
              )}
              {f.helpText ? <span className="mt-0.5 block text-[11px] text-faint">{f.helpText}</span> : null}
            </label>
          );
        })}
      </div>
      <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Salvando...">Salvar campos</SubmitButton>
    </form>
  );
}
