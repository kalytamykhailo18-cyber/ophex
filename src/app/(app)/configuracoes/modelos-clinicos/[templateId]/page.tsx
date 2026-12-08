import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinicalTemplates } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { removeSection, removeVital, duplicateTemplate, setTemplateActive, setDefaultTemplate } from "@/lib/actions/templates";
import { TemplateMetaForm, SectionForm, VitalForm } from "@/components/configuracoes/TemplateForms";
import { IconChevron, IconX } from "@/components/icons";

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
    <div>
      <Link href="/configuracoes/modelos-clinicos" className="inline-flex items-center gap-1 text-sm font-medium text-muted hover:text-brand">
        <IconChevron className="h-4 w-4 rotate-180" /> Modelos clínicos
      </Link>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="page-title flex items-center gap-2">
            {tpl.name}
            {tpl.isDefault ? <span className="badge badge-success">Padrão</span> : null}
            {!tpl.active ? <span className="badge badge-muted">Aposentado</span> : null}
          </h1>
          <p className="mt-1 text-sm text-muted">{kindLabel[tpl.kind] ?? tpl.kind} · versão {tpl.version} · atualizado {tpl.updatedAt.toLocaleDateString("pt-BR")}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {tpl.active && !tpl.isDefault ? (
            <form action={setDefaultTemplate}><input type="hidden" name="id" value={tpl.id} /><button className="btn btn-sm btn-outline">Tornar padrão</button></form>
          ) : null}
          <form action={duplicateTemplate}><input type="hidden" name="id" value={tpl.id} /><button className="btn btn-sm btn-outline">Duplicar</button></form>
          <form action={setTemplateActive}>
            <input type="hidden" name="id" value={tpl.id} />
            <input type="hidden" name="active" value={tpl.active ? "0" : "1"} />
            <button className="btn btn-sm btn-ghost">{tpl.active ? "Aposentar" : "Reativar"}</button>
          </form>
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
              <ul className="divide-y divide-line">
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
                    <form action={removeSection}>
                      <input type="hidden" name="id" value={tpl.id} />
                      <input type="hidden" name="index" value={i} />
                      <button className="btn btn-sm btn-ghost" title="Remover"><IconX className="h-4 w-4" /></button>
                    </form>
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
              <ul className="divide-y divide-line">
                {tpl.vitals.map((v, i) => (
                  <li key={i} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <span className="text-ink">
                      {v.label}
                      {v.unit ? <span className="text-faint"> ({v.unit})</span> : null}
                      <span className="text-faint"> · normal {v.min ?? "–"}{v.max != null ? ` a ${v.max}` : "+"}</span>
                    </span>
                    <form action={removeVital}>
                      <input type="hidden" name="id" value={tpl.id} />
                      <input type="hidden" name="index" value={i} />
                      <button className="btn btn-sm btn-ghost" title="Remover"><IconX className="h-4 w-4" /></button>
                    </form>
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
