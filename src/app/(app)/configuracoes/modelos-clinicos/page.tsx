import Link from "next/link";
import { and, asc, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { clinicalTemplates, clinicalFavorites } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { removeFavorite, applyStarterTemplate } from "@/lib/actions/templates";
import { TemplateCreateForm, FavoriteForm } from "@/components/configuracoes/TemplateForms";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import { IconArrowRight, IconX } from "@/components/icons";

export const metadata = { title: "Modelos clínicos" };

const kindLabel: Record<string, string> = {
  encounter: "Atendimento / evolução",
  anamnesis: "Anamnese",
  procedure_note: "Nota de procedimento",
};

export default async function TemplatesPage() {
  const user = await requireUser();
  await requireCap(user, "settings.view");

  const [templates, favorites] = await Promise.all([
    db
      .select()
      .from(clinicalTemplates)
      .where(eq(clinicalTemplates.companyId, user.companyId))
      .orderBy(desc(clinicalTemplates.active), asc(clinicalTemplates.name)),
    db
      .select()
      .from(clinicalFavorites)
      .where(eq(clinicalFavorites.companyId, user.companyId))
      .orderBy(asc(clinicalFavorites.name)),
  ]);

  const meds = favorites.filter((f) => f.kind === "medication");
  const procs = favorites.filter((f) => f.kind === "procedure");

  return (
    <div className="stagger">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Modelos clínicos" subtitle="Monte, sem programar, como cada especialidade registra atendimentos, sinais vitais e favoritos." />

      <div className="grid gap-5 lg:grid-cols-3">
        <div className="stagger-cards lg:col-span-2 space-y-4">
          <div className="card card-pad space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title">Biblioteca de modelos</h2>
              <TemplateCreateForm />
            </div>
            {templates.length === 0 ? (
              <div className="anim-field rounded-lg border border-dashed border-line p-4">
                <p className="text-sm text-muted">Nenhum modelo ainda. Comece com um modelo de anamnese/evolução pronto e ajuste à sua rotina, ou crie o seu do zero.</p>
                <form action={applyStarterTemplate} className="mt-3">
                  <SubmitButton className="btn btn-sm btn-primary" pendingLabel="Aplicando...">Aplicar modelo inicial</SubmitButton>
                </form>
              </div>
            ) : (
              <ul className="divide-y divide-line">
                {templates.map((t) => (
                  <li key={t.id}>
                    <Link href={`/configuracoes/modelos-clinicos/${t.id}`} className="group -mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-3 transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium text-ink">{t.name}</span>
                          {t.isDefault ? <span className="badge badge-success">Padrão</span> : null}
                          {!t.active ? <span className="badge badge-muted">Aposentado</span> : null}
                          <span className="text-[11px] text-faint">v{t.version}</span>
                        </div>
                        <div className="mt-0.5 text-xs text-muted">
                          {kindLabel[t.kind] ?? t.kind}
                          {t.specialty ? ` · ${t.specialty}` : ""}
                          {t.appointmentType ? ` · ${t.appointmentType}` : ""}
                          {" · "}{t.sections.length} seções · {t.vitals.length} sinais vitais
                        </div>
                      </div>
                      <IconArrowRight className="h-4 w-4 shrink-0 text-faint transition-all duration-150 group-hover:translate-x-0.5 group-hover:text-brand" />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        {/* Favoritos */}
        <div className="stagger-cards space-y-4">
          <div className="card card-pad space-y-3">
            <h3 className="text-sm font-semibold text-ink">Medicamentos favoritos</h3>
            {meds.length === 0 ? <p className="text-xs text-muted">Nenhum favorito.</p> : (
              <ul className="space-y-1.5">
                {meds.map((f) => (
                  <li key={f.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-ink">{f.name}{f.detail ? <span className="text-faint"> · {f.detail}</span> : null}</span>
                    <form action={removeFavorite}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-sm btn-ghost" pendingLabel="" title="Remover" aria-label={`Remover ${f.name}`}><IconX className="h-4 w-4" /></SubmitButton></form>
                  </li>
                ))}
              </ul>
            )}
            <FavoriteForm kind="medication" />
          </div>
          <div className="card card-pad space-y-3">
            <h3 className="text-sm font-semibold text-ink">Procedimentos favoritos</h3>
            {procs.length === 0 ? <p className="text-xs text-muted">Nenhum favorito.</p> : (
              <ul className="space-y-1.5">
                {procs.map((f) => (
                  <li key={f.id} className="flex items-center justify-between gap-2 text-sm">
                    <span className="text-ink">{f.name}{f.detail ? <span className="text-faint"> · {f.detail}</span> : null}</span>
                    <form action={removeFavorite}><input type="hidden" name="id" value={f.id} /><SubmitButton className="btn btn-sm btn-ghost" pendingLabel="" title="Remover" aria-label={`Remover ${f.name}`}><IconX className="h-4 w-4" /></SubmitButton></form>
                  </li>
                ))}
              </ul>
            )}
            <FavoriteForm kind="procedure" />
          </div>
        </div>
      </div>
    </div>
  );
}
