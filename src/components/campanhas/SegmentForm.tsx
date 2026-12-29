"use client";

// Fase 5 §5.1 — Construtor de público. Combina critérios (etapa, etiqueta, campo
// personalizado, última visita, origem, consentimento) e mostra a contagem ao
// vivo antes de salvar. A contagem vem de uma ação de servidor (nunca estima no
// cliente), para refletir exatamente quem o disparo alcançaria hoje.
import { useActionState, useEffect, useState } from "react";
import { previewSegmentAction, saveSegment, type PreviewState } from "@/lib/actions/segments";
import { SubmitButton, Spinner } from "@/components/ui/SubmitButton";
import { useUnsavedGuard } from "@/components/ui/UnsavedGuard";
import type { SegmentDef } from "@/lib/segments";

type Opt = { key: string; label: string };

export default function SegmentForm({
  initial,
  stages,
  tags,
  sources,
  customFields,
}: {
  initial?: { id: string; name: string; description: string | null; def: SegmentDef } | null;
  stages: Opt[];
  tags: { id: string; name: string }[];
  sources: string[];
  customFields: { key: string; label: string }[];
}) {
  const [state, preview, pending] = useActionState<PreviewState, FormData>(previewSegmentAction, { count: 0, empty: true });
  // A contagem pré-visualizada fica obsoleta assim que um CRITÉRIO muda (nome e
  // descrição não contam, pois não afetam quem o público alcança). Marcamos como
  // obsoleta para o usuário não salvar confiando num número que já não bate, e
  // limpamos a marca quando uma nova pré-visualização chega.
  const [stale, setStale] = useState(false);
  useEffect(() => { setStale(false); }, [state]);
  // Avisa ao sair com critérios/nome editados e ainda não salvos. O guard só
  // intercepta cliques em links e fechar/recarregar — não o submit da action de
  // salvar (que navega de volta à lista). A pré-visualização mantém o form, então
  // "sujo" segue verdadeiro até salvar de fato.
  const [dirty, setDirty] = useState(false);
  useUnsavedGuard(dirty);
  const def = initial?.def ?? {};
  const has = (arr: string[] | undefined, v: string) => !!arr?.includes(v);

  return (
    <form
      action={preview}
      onChange={(e) => {
        setDirty(true);
        const n = (e.target as HTMLElement).getAttribute("name");
        if (n !== "name" && n !== "description") setStale(true);
      }}
      className="card card-pad space-y-4"
    >
      <input type="hidden" name="id" value={initial?.id ?? ""} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className="label">Nome do público</label>
          <input name="name" required defaultValue={initial?.name ?? ""} className="input" placeholder="Ex.: Pacientes de convênio sem retorno há 6 meses" />
        </div>
        <div>
          <label className="label">Descrição (opcional)</label>
          <input name="description" defaultValue={initial?.description ?? ""} className="input" placeholder="Para que serve este público" />
        </div>
      </div>

      <fieldset className="space-y-3 rounded-xl border border-line p-3">
        <legend className="px-1 text-xs font-semibold uppercase tracking-wide text-faint">Critérios</legend>

        <div>
          <span className="label">Etapa no funil</span>
          <div className="flex flex-wrap gap-2">
            {stages.map((s) => (
              <label key={s.key} className="inline-flex items-center gap-1.5 text-sm">
                <input type="checkbox" name="stage" value={s.key} defaultChecked={has(def.stages, s.key)} /> {s.label}
              </label>
            ))}
          </div>
        </div>

        {tags.length > 0 ? (
          <div>
            <span className="label">Etiquetas (qualquer uma)</span>
            <div className="flex flex-wrap gap-2">
              {tags.map((t) => (
                <label key={t.id} className="inline-flex items-center gap-1.5 text-sm">
                  <input type="checkbox" name="tag" value={t.id} defaultChecked={has(def.tagIds, t.id)} /> {t.name}
                </label>
              ))}
            </div>
          </div>
        ) : null}

        {sources.length > 0 ? (
          <div>
            <span className="label">Origem</span>
            <div className="flex flex-wrap gap-2">
              {sources.map((s) => (
                <label key={s} className="inline-flex items-center gap-1.5 text-sm">
                  <input type="checkbox" name="source" value={s} defaultChecked={has(def.sources, s)} /> {s}
                </label>
              ))}
            </div>
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span className="label">Consentimento (marketing)</span>
            <div className="flex flex-wrap gap-2">
              {([["granted", "Deu consentimento"], ["unknown", "Sem registro"], ["withdrawn", "Descadastrado"]] as const).map(([k, l]) => (
                <label key={k} className="inline-flex items-center gap-1.5 text-sm">
                  <input type="checkbox" name="consent" value={k} defaultChecked={has(def.consent, k)} /> {l}
                </label>
              ))}
            </div>
          </div>
          <div>
            <span className="label">Tipo de pagador</span>
            <div className="flex flex-wrap gap-2">
              {([["private", "Particular"], ["insurance", "Convênio"]] as const).map(([k, l]) => (
                <label key={k} className="inline-flex items-center gap-1.5 text-sm">
                  <input type="checkbox" name="payer" value={k} defaultChecked={has(def.payerType, k)} /> {l}
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span className="label">Última visita</span>
            <div className="flex items-center gap-2">
              <select name="lastVisitOp" defaultValue={def.lastVisit?.op ?? ""} className="select">
                <option value="">Sem filtro</option>
                <option value="within">Atendido nos últimos</option>
                <option value="notwithin">Sem atendimento há</option>
              </select>
              <input name="lastVisitDays" type="number" min={1} defaultValue={def.lastVisit?.days ?? ""} className="input w-24" placeholder="dias" />
              <span className="text-sm text-faint">dias</span>
            </div>
          </div>
          <div>
            <span className="label">Canal exigido</span>
            <select name="requireChannel" defaultValue={def.requireChannel ?? ""} className="select">
              <option value="">Qualquer</option>
              <option value="whatsapp">Tem WhatsApp (telefone)</option>
              <option value="email">Tem e-mail</option>
            </select>
          </div>
          <div>
            <span className="label">Aniversário</span>
            <select name="birthday" defaultValue={def.birthday ?? ""} className="select" data-birthday-select>
              <option value="">Sem filtro</option>
              <option value="this_month">Faz aniversário este mês</option>
              <option value="today">Faz aniversário hoje</option>
            </select>
            <p className="mt-1 text-xs text-faint">Usa a data de nascimento do contato (contatos sem data não entram).</p>
          </div>
        </div>

        {customFields.length > 0 ? (
          <div>
            <span className="label">Campo personalizado</span>
            <div className="flex flex-wrap items-center gap-2">
              <select name="customFieldKey" defaultValue={def.customField?.key ?? ""} className="select">
                <option value="">Sem filtro</option>
                {customFields.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
              </select>
              <select name="customFieldOp" defaultValue={def.customField?.op ?? "is"} className="select">
                <option value="is">é</option>
                <option value="is_not">não é</option>
                <option value="contains">contém</option>
              </select>
              <input name="customFieldValue" defaultValue={def.customField?.value ?? ""} className="input" placeholder="valor" />
            </div>
          </div>
        ) : null}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" formNoValidate aria-busy={pending || undefined} data-pending={pending ? "" : undefined} className="btn btn-outline" disabled={pending}>
          {pending && <Spinner className="mr-2" />}
          {pending ? "Calculando..." : "Pré-visualizar contagem"}
        </button>
        <SubmitButton formAction={saveSegment} className="btn btn-primary">
          {initial?.id ? "Salvar alterações" : "Salvar público"}
        </SubmitButton>
        {state.error ? <span className="text-sm text-danger">{state.error}</span> : null}
        {!state.error && !state.empty && !stale ? (
          <span className="badge badge-info anim-field" data-testid="preview-count">{state.count} contato(s) neste público</span>
        ) : null}
        {!state.error && !state.empty && stale ? (
          <span className="text-xs text-faint" data-preview-stale>Critérios mudaram. Pré-visualize de novo para a contagem atual.</span>
        ) : null}
      </div>
    </form>
  );
}
