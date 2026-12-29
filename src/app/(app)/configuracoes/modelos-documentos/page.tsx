import Link from "next/link";
import { redirect } from "next/navigation";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { documentTemplates } from "@/db/schema";
import { requireUser, requireCap } from "@/lib/guard";
import { createDocTemplate, updateDocTemplate, setDocTemplateActive } from "@/lib/actions/clinical-documents";
import { docKindLabel, type DocKind } from "@/lib/clinical-documents";
import PageHeader from "@/components/PageHeader";
import { SubmitButton } from "@/components/ui/SubmitButton";
import DocTemplateBodyField from "@/components/configuracoes/DocTemplateBodyField";

export const metadata = { title: "Modelos de documentos" };

const MANAGEMENT = new Set(["owner", "admin", "manager"]);
const KINDS: DocKind[] = ["certificate", "declaration", "report", "other"];

export default async function ModelosDocumentosPage({ searchParams }: { searchParams: Promise<{ edit?: string; err?: string; ok?: string }> }) {
  const user = await requireUser();
  await requireCap(user, "settings.view");
  if (!MANAGEMENT.has(user.role)) redirect("/sem-permissao");
  const { edit, err, ok } = await searchParams;
  const okMsg = ok === "criado" ? "Modelo criado." : ok === "salvo" ? "Modelo salvo." : null;

  const rows = await db
    .select({ id: documentTemplates.id, kind: documentTemplates.kind, title: documentTemplates.title, body: documentTemplates.body, active: documentTemplates.active })
    .from(documentTemplates)
    .where(eq(documentTemplates.companyId, user.companyId))
    .orderBy(desc(documentTemplates.createdAt));

  const editing = edit ? rows.find((r) => r.id === edit) : null;

  return (
    <div data-doc-templates className="stagger">
      <PageHeader backHref="/configuracoes" backLabel="Administração" title="Modelos de documentos" subtitle="Atestados, declarações e relatórios a partir de modelos editáveis." />

      {err === "dados" ? <p className="anim-field mb-4 rounded-lg border border-danger/30 bg-danger-50 px-3 py-2 text-sm text-danger">Informe o título e o corpo do modelo.</p> : null}
      {okMsg ? <p className="anim-field mb-4 rounded-lg border border-success/30 bg-success-50 px-3 py-2 text-sm text-success" data-template-ok>{okMsg}</p> : null}

      <div className="card card-pad mb-5">
        <h2 className="section-title mb-3">{editing ? "Editar modelo" : "Novo modelo"}</h2>
        <form action={editing ? updateDocTemplate : createDocTemplate} className="space-y-3" data-template-form>
          {editing ? <input type="hidden" name="id" value={editing.id} /> : null}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-xs sm:col-span-1">Tipo
              <select name="kind" defaultValue={editing?.kind ?? "certificate"} className="select select-sm w-full" data-template-kind>
                {KINDS.map((k) => <option key={k} value={k}>{docKindLabel[k]}</option>)}
              </select>
            </label>
            <label className="block text-xs sm:col-span-2">Título
              <input name="title" required defaultValue={editing?.title ?? ""} maxLength={160} className="input input-sm w-full" data-template-title />
            </label>
          </div>
          <DocTemplateBodyField key={editing?.id ?? "new"} defaultValue={editing?.body ?? ""} />
          <div className="flex gap-2">
            <SubmitButton className="btn btn-sm btn-primary" pendingLabel={editing ? "Salvando..." : "Criando..."} data-template-save>{editing ? "Salvar modelo" : "Criar modelo"}</SubmitButton>
            {editing ? <Link href="/configuracoes/modelos-documentos" className="btn btn-sm btn-ghost">Cancelar</Link> : null}
          </div>
        </form>
      </div>

      {rows.length === 0 ? (
        <div className="card card-pad text-sm text-muted">Nenhum modelo ainda.</div>
      ) : (
        <div className="stagger-cards space-y-2" data-template-list>
          {rows.map((t) => (
            <div key={t.id} className={`card card-pad flex items-start justify-between gap-3 ${editing?.id === t.id ? "ring-2 ring-brand ring-offset-1 ring-offset-canvas" : ""}`} data-template-row data-template-active={t.active ? "1" : "0"} data-template-editing={editing?.id === t.id ? "1" : undefined}>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-ink">{t.title}</span>
                  <span className="badge badge-muted">{docKindLabel[t.kind]}</span>
                  {!t.active ? <span className="badge badge-danger">inativo</span> : null}
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-muted">{t.body}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Link href={`/configuracoes/modelos-documentos?edit=${t.id}`} aria-current={editing?.id === t.id ? "true" : undefined} className={`btn btn-sm ${editing?.id === t.id ? "btn-primary" : "btn-outline"}`}>{editing?.id === t.id ? "Editando" : "Editar"}</Link>
                <form action={setDocTemplateActive}>
                  <input type="hidden" name="id" value={t.id} />
                  <input type="hidden" name="active" value={t.active ? "false" : "true"} />
                  <SubmitButton className="btn btn-sm btn-ghost" pendingLabel="Salvando..." data-template-toggle>{t.active ? "Arquivar" : "Reativar"}</SubmitButton>
                </form>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
