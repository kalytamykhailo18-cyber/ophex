import BackButton from "@/components/BackButton";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinicalTemplates } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { removeSection, removeVital, moveSection, moveVital, duplicateTemplate, setTemplateActive, setDefaultTemplate } from "@/lib/actions/templates";
import { TemplateMetaForm, SectionForm, VitalForm } from "@/components/configuracoes/TemplateForms";
import { SubmitButton } from "@/components/ui/SubmitButton";
import ConfirmSubmitButton from "@/components/ui/ConfirmSubmitButton";
import { IconX } from "@/components/icons";

export const metadata = { title: "Modelo clínico" };

const kindLabel: Record<string, string> = {
  encounter: "Atendimento / evolução",
  anamnesis: "Anamnese",
  procedure_note: "Nota de procedimento",
};
const fieldLabel: Record<string, string> = { text: "Texto curto", textarea: "Texto longo", select: "Lista de opções" };

export default async function TemplateEditorPage({ params }: { params: Promise<{ templateId: string }> }) {
  const { templateId } = await params;
  const user = await requireUser();
  await requireCap(user, "settings.view");

  const rows = await db
    .select()
    .from(clinicalTemplates)
    .where(and(eq(clinicalTemplates.id, templateId), eq(clinicalTemplates.companyId, user.companyId)))
    .limit(1);
  const tpl = rows[0];
  if (!tpl) notFound();

  return (
    <div className="stagger">
      <BackButton fallbackHref="/configuracoes/modelos-clinicos" label="Modelos clínicos" className="link inline-flex items-center gap-1 text-sm font-medium" />

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="page-title flex items-center gap-2">
            {tpl.name}
            {tpl.isDefault ? <span className="badge badge-success">Padrão</span> : null}
            {!tpl.active ? <span className="badge badge-muted">Aposentado</span> : null}
          </h1>
          <p className="mt-1 text-sm text-muted">{kindLabel[tpl.kind] ?? tpl.kind} · versão {tpl.version} · atualizado {tpl.updatedAt.toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {tpl.active && !tpl.isDefault ? (
            <form action={setDefaultTemplate}><input type="hidden" name="id" value={tpl.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Salvando...">Tornar padrão</SubmitButton></form>
          ) : null}
          <form action={duplicateTemplate}><input type="hidden" name="id" value={tpl.id} /><SubmitButton className="btn btn-sm btn-outline" pendingLabel="Duplicando...">Duplicar</SubmitButton></form>
          {tpl.isDefault ? (
            // Aposentar o modelo padrão deixa este tipo de registro SEM padrão (o
            // servidor zera isDefault ao aposentar) e reativar não o devolve como
            // padrão. É uma consequência não óbvia: confirma e explica antes (§137).
            <ConfirmSubmitButton
              action={setTemplateActive}
              fields={{ id: tpl.id, active: "0" }}
              triggerLabel="Aposentar"
              triggerClassName="btn btn-sm btn-ghost"
              triggerProps={{ "data-retire-default": tpl.id }}
              title="Aposentar o modelo padrão?"
              description={<>
                <strong>{tpl.name}</strong> é o modelo padrão de <strong>{kindLabel[tpl.kind] ?? tpl.kind}</strong>. Ao aposentar, este tipo de registro fica sem padrão até você eleger outro, e reativar depois não o torna padrão de novo. O histórico é preservado.
              </>}
              confirmLabel="Aposentar modelo"
              cancelLabel="Voltar"
              successMessage="Modelo aposentado. Defina um novo padrão para este tipo."
              danger={false}
            />
          ) : (
            <form action={setTemplateActive}>
              <input type="hidden" name="id" value={tpl.id} />
              <input type="hidden" name="active" value={tpl.active ? "0" : "1"} />
              <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Salvando...">{tpl.active ? "Aposentar" : "Reativar"}</SubmitButton>
            </form>
          )}
        </div>
      </div>

      <div className="mt-4 grid gap-5 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-4">
          <div className="card card-pad space-y-3">
            <h2 className="section-title">Dados do modelo</h2>
            <TemplateMetaForm template={{ id: tpl.id, name: tpl.name, specialty: tpl.specialty, appointmentType: tpl.appointmentType }} />
          </div>

          {/* Seções */}
          <div className="card card-pad space-y-3">
            <h2 className="section-title">Seções do registro</h2>
            {tpl.sections.length === 0 ? (
              <p className="text-sm text-muted">Nenhuma seção. Adicione as partes do registro (queixa, exame físico, conduta...).</p>
            ) : (
              <ul className="stagger-cards divide-y divide-line">
                {tpl.sections.map((s, i) => (
                  <li key={i} className="flex items-start justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-ink">{s.label}</span>
                        {s.required ? <span className="text-[11px] text-danger">obrigatória</span> : null}
                        <span className="text-[11px] text-faint">{fieldLabel[s.type] ?? s.type}</span>
                      </div>
                      {s.defaultText ? <p className="mt-0.5 text-xs text-muted">Padrão: {s.defaultText}</p> : null}
                      {s.options && s.options.length ? <p className="mt-0.5 text-xs text-faint">Opções: {s.options.join(", ")}</p> : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <form action={moveSection}>
                        <input type="hidden" name="id" value={tpl.id} /><input type="hidden" name="index" value={i} /><input type="hidden" name="dir" value="up" />
                        <SubmitButton disabled={i === 0} pendingLabel="" aria-label={`Mover a seção ${s.label} para cima`} title="Mover para cima" className="btn btn-sm btn-ghost disabled:opacity-30">↑</SubmitButton>
                      </form>
                      <form action={moveSection}>
                        <input type="hidden" name="id" value={tpl.id} /><input type="hidden" name="index" value={i} /><input type="hidden" name="dir" value="down" />
                        <SubmitButton disabled={i === tpl.sections.length - 1} pendingLabel="" aria-label={`Mover a seção ${s.label} para baixo`} title="Mover para baixo" className="btn btn-sm btn-ghost disabled:opacity-30">↓</SubmitButton>
                      </form>
                      <ConfirmSubmitButton
                        action={removeSection}
                        fields={{ id: tpl.id, index: String(i) }}
                        triggerLabel={<IconX className="h-4 w-4" />}
                        triggerClassName="btn btn-sm btn-ghost"
                        triggerProps={{ title: "Remover", "aria-label": `Remover seção ${s.label}` }}
                        title="Remover esta seção do modelo?"
                        description={<>A seção <strong>{s.label}</strong> sai deste modelo e não aparece mais em novos atendimentos que o usarem. Os registros já feitos não mudam. Não dá para desfazer.</>}
                        confirmLabel="Remover seção"
                        successMessage="Seção removida do modelo."
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <SectionForm templateId={tpl.id} />
          </div>

          {/* Sinais vitais */}
          <div className="card card-pad space-y-3">
            <h2 className="section-title">Sinais vitais e faixas</h2>
            <p className="text-xs text-faint">As faixas definidas aqui passam a reger o destaque de valor fora do normal no editor de atendimento (8.2).</p>
            {tpl.vitals.length === 0 ? (
              <p className="text-sm text-muted">Nenhum sinal vital configurado.</p>
            ) : (
              <ul className="stagger-cards divide-y divide-line">
                {tpl.vitals.map((v, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <span className="text-ink">
                      {v.label}
                      {v.unit ? <span className="text-faint"> ({v.unit})</span> : null}
                      <span className="text-faint"> · normal {v.min ?? "–"}{v.max != null ? ` a ${v.max}` : "+"}</span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <form action={moveVital}>
                        <input type="hidden" name="id" value={tpl.id} /><input type="hidden" name="index" value={i} /><input type="hidden" name="dir" value="up" />
                        <SubmitButton disabled={i === 0} pendingLabel="" aria-label={`Mover o sinal vital ${v.label} para cima`} title="Mover para cima" className="btn btn-sm btn-ghost disabled:opacity-30">↑</SubmitButton>
                      </form>
                      <form action={moveVital}>
                        <input type="hidden" name="id" value={tpl.id} /><input type="hidden" name="index" value={i} /><input type="hidden" name="dir" value="down" />
                        <SubmitButton disabled={i === tpl.vitals.length - 1} pendingLabel="" aria-label={`Mover o sinal vital ${v.label} para baixo`} title="Mover para baixo" className="btn btn-sm btn-ghost disabled:opacity-30">↓</SubmitButton>
                      </form>
                      <ConfirmSubmitButton
                        action={removeVital}
                        fields={{ id: tpl.id, index: String(i) }}
                        triggerLabel={<IconX className="h-4 w-4" />}
                        triggerClassName="btn btn-sm btn-ghost"
                        triggerProps={{ title: "Remover", "aria-label": `Remover sinal vital ${v.label}` }}
                        title="Remover este sinal vital?"
                        description={<>O sinal vital <strong>{v.label}</strong> sai do modelo, com a faixa de normalidade dele. Deixa de ser pedido e destacado nos atendimentos que usarem o modelo. Não dá para desfazer.</>}
                        confirmLabel="Remover sinal vital"
                        successMessage="Sinal vital removido."
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <VitalForm templateId={tpl.id} />
          </div>
        </div>

        {/* Pré-visualização */}
        <div className="space-y-4">
          <div className="card card-pad">
            <h3 className="text-sm font-semibold text-ink">Pré-visualização</h3>
            <p className="mt-0.5 text-xs text-faint">Como o registro aparece no editor de atendimento.</p>
            <div className="mt-3 space-y-3">
              {tpl.sections.length === 0 ? (
                <p className="text-xs text-muted">Adicione seções para ver a pré-visualização.</p>
              ) : (
                tpl.sections.map((s, i) => (
                  <div key={i}>
                    <label className="label">{s.label}{s.required ? <span className="text-danger"> *</span> : null}</label>
                    {s.type === "textarea" ? (
                      <div className="textarea min-h-[3rem] whitespace-pre-wrap text-sm text-muted">{s.defaultText || "..."}</div>
                    ) : s.type === "select" ? (
                      <select className="select" disabled defaultValue="">
                        <option value="" disabled>Selecionar</option>
                        {(s.options ?? []).map((o) => <option key={o}>{o}</option>)}
                      </select>
                    ) : (
                      <div className="input text-sm text-muted">{s.defaultText || "..."}</div>
                    )}
                  </div>
                ))
              )}
              {tpl.vitals.length ? (
                <div className="border-t border-line pt-3">
                  <div className="label">Sinais vitais</div>
                  <div className="flex flex-wrap gap-2">
                    {tpl.vitals.map((v, i) => (
                      <span key={i} className="badge badge-muted">{v.label}{v.unit ? ` (${v.unit})` : ""}</span>
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
          <div className="card card-pad text-xs text-muted">
            Editar um modelo cria uma nova versão e nunca altera notas já escritas: registros antigos mantêm a estrutura com que foram feitos. Aposentar preserva o histórico e só impede novas escolhas. Aplicar o modelo no editor de atendimento e usar estas faixas no destaque dos sinais vitais é a próxima ligação com a seção 8.2.
          </div>
        </div>
      </div>
    </div>
  );
}
